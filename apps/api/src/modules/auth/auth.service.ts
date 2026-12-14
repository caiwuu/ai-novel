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
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import * as argon2 from "argon2";
import { ulid } from "ulid";
import { ERROR_CODES } from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { JwtAuthService } from "./jwt.service";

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
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtAuthService,
  ) {}

  // -------------------------------------------------------------------------
  // 注册
  // -------------------------------------------------------------------------

  async register(input: {
    email: string;
    password: string;
    displayName?: string;
  }): Promise<RegisteredUser> {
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
