/**
 * 邮箱密码鉴权主服务（M6.1）。
 *
 * 职责：
 *   - 注册：邮箱去重 + argon2id 哈希 + 创建 User
 *   - 登录：校验密码 + 创建 Session（refresh token） + 返回用户基本信息
 *   - 登出：撤销当前 session
 *   - refresh：用 refresh token 换一对新 token（旋转策略）
 *
 * 依赖：JwtAuthService（access token） + Prisma（User / Session）
 *
 * 重要约定：
 *   - 仅在 APP_MODE=saas 时被装载（在 controller 里二次保护）
 *   - 所有"用户输入的明文密码 / refresh token"在跨进程边界前必须哈希
 *   - 错误码统一用 ERROR_CODES（前端按 code 分支处理）
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, randomBytes } from "node:crypto";
import * as argon2 from "argon2";
import { ulid } from "ulid";
import { ERROR_CODES } from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { JwtAuthService } from "./jwt.service";
import { MailService } from "../mail/mail.service";

const RESET_TTL_MS = 30 * 60_000;
/** 同一邮箱两次申请至少间隔 60s：防止被拿来对某人邮箱刷信 */
const RESET_COOLDOWN_MS = 60_000;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;

interface RegisteredUser {
  id: string;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
}

interface LoginResult {
  user: RegisteredUser;
  accessToken: string;
  refreshToken: string;
}

@Injectable()
export class AuthService {
  private readonly log = new Logger("AuthService");
  private readonly resetCooldown = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtAuthService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  // -------------------------------------------------------------------------
  // 找回密码
  // -------------------------------------------------------------------------

  get passwordResetEnabled(): boolean {
    return this.mail.enabled;
  }

  /**
   * 申请重置。无论邮箱是否注册、是否被封都返回同样的结果（不泄露账号是否存在），
   * 只有真实存在且未被封的账号才会收到邮件。
   */
  async requestPasswordReset(rawEmail: string): Promise<void> {
    if (!this.mail.enabled) {
      throw new ServiceUnavailableException({
        error: { code: ERROR_CODES.PASSWORD_RESET_UNAVAILABLE, message: "服务器未配置邮件服务，暂不能通过邮件找回密码" },
      });
    }
    const email = this.normalizeEmail(rawEmail);
    const now = Date.now();
    const last = this.resetCooldown.get(email);
    if (last && now - last < RESET_COOLDOWN_MS) {
      throw new HttpException(
        {
          error: {
            code: ERROR_CODES.RATE_LIMITED,
            message: `请求太频繁，请 ${Math.ceil((RESET_COOLDOWN_MS - (now - last)) / 1000)} 秒后再试`,
          },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.resetCooldown.set(email, now);
    // 防内存无限增长：顺手清掉过期的冷却记录
    if (this.resetCooldown.size > 5000) {
      for (const [k, t] of this.resetCooldown) if (now - t > RESET_COOLDOWN_MS) this.resetCooldown.delete(k);
    }

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.isSuspended) return;

    const token = randomBytes(32).toString("base64url");
    await this.prisma.$transaction([
      // 新链接发出后旧链接立刻作废：邮箱里只有最新那封是有效的，不会让人点错
      this.prisma.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.passwordResetToken.create({
        data: {
          id: `prt_${ulid()}`,
          userId: user.id,
          tokenHash: sha256(token),
          expiresAt: new Date(now + RESET_TTL_MS),
        },
      }),
    ]);

    const base = (
      this.config.get<string>("APP_PUBLIC_URL") ||
      this.config.get<string>("OAUTH_FRONTEND_BASE_URL") ||
      "http://localhost:3000"
    ).replace(/\/+$/, "");
    const link = `${base}/reset-password?token=${encodeURIComponent(token)}`;
    const name = user.displayName || email.split("@")[0];
    try {
      await this.mail.send({
        to: email,
        subject: "重置你的 AI 小说工坊密码",
        text:
          `${name}，你好：\n\n有人（希望是你）申请重置 AI 小说工坊的登录密码。点击下面的链接设置新密码，30 分钟内有效，只能使用一次：\n\n${link}\n\n` +
          `如果不是你本人操作，忽略这封邮件即可，你的密码不会改变。`,
        html:
          `<p>${escapeHtml(name)}，你好：</p><p>有人（希望是你）申请重置 AI 小说工坊的登录密码。点击下面的按钮设置新密码，<b>30 分钟内有效，只能使用一次</b>。</p>` +
          `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#6d5cf6;color:#fff;border-radius:8px;text-decoration:none">设置新密码</a></p>` +
          `<p style="color:#888;font-size:12px">按钮无法点击时，复制这个链接到浏览器：<br>${escapeHtml(link)}</p>` +
          `<p style="color:#888;font-size:12px">如果不是你本人操作，忽略这封邮件即可，你的密码不会改变。</p>`,
      });
    } catch (e) {
      // 发信失败要让用户知道（否则他会一直等一封不会来的信）；不暴露 SMTP 细节
      this.log.error(`reset mail to ${email} failed: ${(e as Error).message}`);
      this.resetCooldown.delete(email);
      throw new ServiceUnavailableException({
        error: { code: ERROR_CODES.PASSWORD_RESET_UNAVAILABLE, message: "邮件发送失败，请稍后再试" },
      });
    }
  }

  /** 用邮件里的令牌设新密码。成功后撤销该用户全部会话（可能有人拿着旧密码登录着） */
  async resetPassword(token: string, password: string): Promise<void> {
    this.assertStrongPassword(password);
    const row = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: { select: { id: true, isSuspended: true } } },
    });
    if (!row || row.usedAt || row.expiresAt.getTime() < Date.now() || row.user.isSuspended) {
      throw new BadRequestException({
        error: { code: ERROR_CODES.RESET_TOKEN_INVALID, message: "链接已失效或已使用过，请重新申请" },
      });
    }
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    // usedAt 用条件更新抢占：同一链接并发提交两次，只有一次生效
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new BadRequestException({
          error: { code: ERROR_CODES.RESET_TOKEN_INVALID, message: "链接已失效或已使用过，请重新申请" },
        });
      }
      await tx.user.update({ where: { id: row.userId }, data: { passwordHash } });
      await tx.session.updateMany({
        where: { userId: row.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }

  // -------------------------------------------------------------------------
  // 注册
  // -------------------------------------------------------------------------

  async register(input: {
    email: string;
    password: string;
    displayName?: string;
  }): Promise<RegisteredUser> {
    // 读取站点配置：检查是否开放注册 & 新用户默认套餐
    let defaultPlan: "free" | "pro" | "team" = "free";
    try {
      const cfg = await this.prisma.siteConfig.findUnique({
        where: { key: "site_settings" },
      });
      const v = cfg?.value as
        | { registrationEnabled?: boolean; defaultPlan?: string }
        | undefined;
      if (v?.registrationEnabled === false) {
        throw new ForbiddenException({
          error: {
            code: ERROR_CODES.AUTH_NOT_AVAILABLE,
            message: "当前站点已暂停新用户注册",
          },
        });
      }
      if (v?.defaultPlan === "pro" || v?.defaultPlan === "team") {
        defaultPlan = v.defaultPlan;
      }
    } catch (e) {
      if (e instanceof ForbiddenException) throw e;
    }

    const email = this.normalizeEmail(input.email);
    this.assertStrongPassword(input.password);

    const exist = await this.prisma.user.findUnique({ where: { email } });
    if (exist) {
      throw new ConflictException({
        error: {
          code: ERROR_CODES.EMAIL_ALREADY_EXISTS,
          message: "该邮箱已被注册",
        },
      });
    }

    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
    });

    const user = await this.prisma.user.create({
      data: {
        id: `u_${ulid()}`,
        email,
        passwordHash,
        plan: defaultPlan,
        displayName: input.displayName?.trim() || null,
      },
      select: {
        id: true,
        email: true,
        displayName: true,
        avatarUrl: true,
      },
    });
    return user;
  }

  // -------------------------------------------------------------------------
  // 登录
  // -------------------------------------------------------------------------

  async login(input: {
    email: string;
    password: string;
    remember: boolean;
    userAgent?: string;
    ip?: string;
  }): Promise<LoginResult> {
    const email = this.normalizeEmail(input.email);
    const user = await this.prisma.user.findUnique({ where: { email } });
    // 故意不区分"用户不存在"和"密码错误"，避免邮箱探测
    if (!user || !user.passwordHash) {
      throw new UnauthorizedException({
        error: {
          code: ERROR_CODES.INVALID_CREDENTIALS,
          message: "邮箱或密码错误",
        },
      });
    }

    const ok = await argon2.verify(user.passwordHash, input.password);
    if (!ok) {
      throw new UnauthorizedException({
        error: {
          code: ERROR_CODES.INVALID_CREDENTIALS,
          message: "邮箱或密码错误",
        },
      });
    }

    if (user.isSuspended) {
      throw new UnauthorizedException({
        error: {
          code: ERROR_CODES.USER_SUSPENDED,
          message: "账号已被停用，请联系支持",
        },
      });
    }

    const access = this.jwt.signAccessToken(user.id, user.email, {
      isSuspended: user.isSuspended,
    });
    const refresh = this.jwt.generateRefreshToken();
    const ttlMs = input.remember
      ? 30 * 24 * 60 * 60 * 1000
      : 12 * 60 * 60 * 1000;

    await this.prisma.session.create({
      data: {
        id: `s_${ulid()}`,
        userId: user.id,
        refreshHash: refresh.hash,
        userAgent: input.userAgent ?? null,
        ip: input.ip ?? null,
        expiresAt: new Date(Date.now() + ttlMs),
      },
    });

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastSeenAt: new Date() },
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      },
      accessToken: access.token,
      refreshToken: refresh.token,
    };
  }

  // -------------------------------------------------------------------------
  // 登出
  // -------------------------------------------------------------------------

  async logout(refreshTokenPlain: string | null): Promise<void> {
    if (!refreshTokenPlain) return; // 已是登出状态，幂等
    const hash = this.jwt.hashRefreshToken(refreshTokenPlain);
    // 标 revokedAt（不删行，便于审计）
    await this.prisma.session.updateMany({
      where: { refreshHash: hash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  // -------------------------------------------------------------------------
  // Refresh：旋转策略——旧 refresh 立即作废，发新对
  // -------------------------------------------------------------------------

  async refresh(refreshTokenPlain: string): Promise<LoginResult> {
    const hash = this.jwt.hashRefreshToken(refreshTokenPlain);
    const sess = await this.prisma.session.findFirst({
      where: { refreshHash: hash, revokedAt: null },
      include: { user: true },
    });
    if (!sess || sess.expiresAt < new Date()) {
      throw new UnauthorizedException({
        error: {
          code: ERROR_CODES.TOKEN_EXPIRED,
          message: "Session 已过期，请重新登录",
        },
      });
    }
    if (sess.user.isSuspended) {
      throw new UnauthorizedException({
        error: {
          code: ERROR_CODES.USER_SUSPENDED,
          message: "账号已被停用",
        },
      });
    }

    // 旋转：旧的 refresh 标 revoked，发新的（防 replay）
    const newRefresh = this.jwt.generateRefreshToken();
    const newAccess = this.jwt.signAccessToken(
      sess.user.id,
      sess.user.email,
      { isSuspended: sess.user.isSuspended },
    );

    await this.prisma.$transaction([
      this.prisma.session.update({
        where: { id: sess.id },
        data: { revokedAt: new Date() },
      }),
      this.prisma.session.create({
        data: {
          id: `s_${ulid()}`,
          userId: sess.user.id,
          refreshHash: newRefresh.hash,
          userAgent: sess.userAgent,
          ip: sess.ip,
          expiresAt: sess.expiresAt, // 维持原过期时间，"sliding 但不延长"
        },
      }),
    ]);

    return {
      user: {
        id: sess.user.id,
        email: sess.user.email,
        displayName: sess.user.displayName,
        avatarUrl: sess.user.avatarUrl,
      },
      accessToken: newAccess.token,
      refreshToken: newRefresh.token,
    };
  }

  // -------------------------------------------------------------------------
  // 工具
  // -------------------------------------------------------------------------

  private normalizeEmail(s: string): string {
    return s.trim().toLowerCase();
  }

  private assertStrongPassword(p: string): void {
    if (p.length < MIN_PASSWORD || p.length > MAX_PASSWORD) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.WEAK_PASSWORD,
          message: `密码长度需在 ${MIN_PASSWORD}-${MAX_PASSWORD} 之间`,
        },
      });
    }
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
