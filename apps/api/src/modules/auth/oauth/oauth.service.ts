/**
 * §10.4 OAuth 业务逻辑层
 *
 * 职责：
 *   1. 签发 / 校验 state（CSRF 防护 + provider 标识 + 可选 returnUrl）
 *   2. 接到回调后：
 *      a. 找 (provider, providerId) 是否已有 Account → 命中直接登录
 *      b. 未命中但 email 已存在 User → 返 OAUTH_EMAIL_EXISTS（前端提示去登录绑定）
 *      c. 都不命中 → 创建 User + Account 直接登录
 *   3. 创建 session（refresh token）+ 返回 access token，让 controller 设 cookie
 *
 * state 设计：
 *   - 用 jwt（HS256，APP_SECRET 派生密钥）签 5 分钟有效
 *   - payload: { p: provider, n?: nextUrl, j: jti(随机串) }
 *   - 不落库（stateless），通过 jwt 签名本身防 CSRF
 *
 * 重要约定：
 *   - 所有 email 转小写后再比对
 *   - GitHub 隐藏邮箱场景：email=null 走"无邮箱注册"分支，账号 email 字段先用 `${providerId}@github.local` 占位（用户后续可去设置改）
 *   - 仅 saas 模式可用（controller 会 assertSaasMode）
 */
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as jwt from "jsonwebtoken";
import * as crypto from "node:crypto";
import { ulid } from "ulid";
import { ERROR_CODES, type OAuthProvider } from "@ai-novel/shared";
import { PrismaService } from "../../../prisma/prisma.service";
import { JwtAuthService } from "../jwt.service";
import {
  OAuthProviderRegistry,
  OAuthProviderError,
  type OAuthUserInfo,
} from "./providers";

const STATE_TTL_SECONDS = 5 * 60;

interface StatePayload {
  p: OAuthProvider;
  n?: string;
  /** 非空表示当前为"已登录账号绑定第三方"流程，值为发起绑定的 userId */
  b?: string;
  j: string;
  iat?: number;
  exp?: number;
}

/** 该第三方账号已绑定在其他用户下 */
export class OAuthAccountTakenError extends Error {
  constructor(public readonly provider: OAuthProvider) {
    super(`OAuth account (${provider}) is already bound to another user.`);
    this.name = "OAuthAccountTakenError";
  }
}

export class OAuthEmailExistsError extends Error {
  readonly code = ERROR_CODES.OAUTH_EMAIL_EXISTS;
  constructor(public readonly email: string, public readonly provider: OAuthProvider) {
    super(
      `Email ${email} already exists but provider ${provider} is not bound. ` +
        `Sign in with password first, then bind from settings.`,
    );
    this.name = "OAuthEmailExistsError";
  }
}

interface CallbackResult {
  user: {
    id: string;
    email: string;
    displayName: string | null;
    avatarUrl: string | null;
  };
  accessToken: string;
  refreshToken: string;
  /** 前端跳转 next URL（state 里带过来的） */
  nextUrl: string | null;
}

@Injectable()
export class OAuthService {
  private readonly stateSecret: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly jwt: JwtAuthService,
    private readonly registry: OAuthProviderRegistry,
  ) {
    // state 用独立派生（同 APP_SECRET 但 hash 后再加 salt）
    const raw =
      config.get<string>("APP_SECRET") ||
      "ai-novel-dev-fallback-key-please-set-APP_SECRET-in-production";
    this.stateSecret = crypto
      .createHash("sha256")
      .update(raw + "::oauth-state")
      .digest();
  }

  // -------------------------------------------------------------------------
  // state
  // -------------------------------------------------------------------------

  /** 签一个 state token（短 TTL）放 ?state=... 跟 provider 走一圈 */
  signState(
    provider: OAuthProvider,
    nextUrl: string | null,
    bindUserId?: string,
  ): string {
    const payload: StatePayload = {
      p: provider,
      n: nextUrl ?? undefined,
      b: bindUserId || undefined,
      j: crypto.randomBytes(8).toString("base64url"),
    };
    return jwt.sign(payload, this.stateSecret, {
      algorithm: "HS256",
      expiresIn: STATE_TTL_SECONDS,
      issuer: "ai-novel-oauth",
    });
  }

  /** 校验 state；失败抛 Error，controller 翻译成 OAUTH_STATE_INVALID */
  verifyState(stateToken: string, expectedProvider: OAuthProvider): StatePayload {
    let decoded: jwt.JwtPayload | string;
    try {
      decoded = jwt.verify(stateToken, this.stateSecret, {
        algorithms: ["HS256"],
        issuer: "ai-novel-oauth",
      });
    } catch (err) {
      throw new Error(`state verify failed: ${(err as Error).message}`);
    }
    if (typeof decoded === "string" || decoded.p !== expectedProvider) {
      throw new Error("state provider mismatch");
    }
    return decoded as StatePayload;
  }

  // -------------------------------------------------------------------------
  // callback core
  // -------------------------------------------------------------------------

  /**
   * Provider 回调时的核心逻辑。
   *
   * 流程：
   *   1. provider.exchange(code) → 拿到 OAuthUserInfo
   *   2. 找 Account by (provider, providerId) → 命中 → 用 Account.userId 直接登录
   *   3. 未命中：
   *      a. info.email 非空 且 User 已有 → 抛 OAuthEmailExistsError
   *      b. 否则创建新 User + Account
   *   4. 创建 Session（refresh），签 access，返回
   */
  async handleCallback(args: {
    provider: OAuthProvider;
    code: string;
    redirectUri: string;
    nextUrl: string | null;
    userAgent: string | null;
    ip: string | null;
  }): Promise<CallbackResult> {
    const adapter = this.registry.get(args.provider);
    if (!adapter) {
      throw new OAuthProviderError(`provider ${args.provider} not enabled`);
    }
    const info = await adapter.exchange(args.code, args.redirectUri);

    // 1) 已绑过？
    const existingAccount = await this.prisma.account.findUnique({
      where: {
        provider_providerId: {
          provider: args.provider,
          providerId: info.providerId,
        },
      },
      include: { user: true },
    });

    let userId: string;
    if (existingAccount) {
      if (existingAccount.user.isSuspended) {
        // 不进 OAuthEmailExistsError，让 controller 走 USER_SUSPENDED 失败路径更准确
        throw new OAuthSuspendedError();
      }
      userId = existingAccount.user.id;
    } else {
      // 2) 没绑过：看 email 是否已被其他 User 占用
      if (info.email) {
        const emailOwner = await this.prisma.user.findUnique({
          where: { email: info.email },
        });
        if (emailOwner) {
          throw new OAuthEmailExistsError(info.email, args.provider);
        }
      }

      // 3) 创建 User + Account（同事务，避免半成品）
      const created = await this.prisma.$transaction(async (tx) => {
        const newUserId = `u_${ulid()}`;
        // email 必填——GitHub 隐藏邮箱场景用占位，用户可改
        const email =
          info.email ?? `${args.provider}_${info.providerId}@oauth.local`;
        const user = await tx.user.create({
          data: {
            id: newUserId,
            email,
            // OAuth 注册的用户暂无密码（后续可在设置页"设置密码"）
            passwordHash: null,
            displayName: info.displayName,
            avatarUrl: info.avatarUrl,
            // OAuth 邮箱由 provider 验证过（Google 看 email_verified；GitHub primary&verified）
            emailVerifiedAt: info.email ? new Date() : null,
          },
        });
        await tx.account.create({
          data: {
            id: `a_${ulid()}`,
            userId: user.id,
            provider: args.provider,
            providerId: info.providerId,
          },
        });
        return user;
      });
      userId = created.id;
    }

    // 4) 创建 Session + 签 access
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    const access = this.jwt.signAccessToken(user.id, user.email, {
      isSuspended: user.isSuspended,
    });
    const refresh = this.jwt.generateRefreshToken();
    // OAuth 默认按"30 天 remember"——主流 SaaS 默认行为
    await this.prisma.session.create({
      data: {
        id: `s_${ulid()}`,
        userId: user.id,
        refreshHash: refresh.hash,
        userAgent: args.userAgent,
        ip: args.ip,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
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
      nextUrl: args.nextUrl,
    };
  }

  // -------------------------------------------------------------------------
  // 已登录用户的第三方账号绑定 / 查询 / 解绑
  // -------------------------------------------------------------------------

  async listBoundAccounts(userId: string): Promise<{
    accounts: Array<{ provider: string; createdAt: string }>;
    hasPassword: boolean;
    enabledProviders: OAuthProvider[];
  }> {
    const [user, accounts] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { passwordHash: true },
      }),
      this.prisma.account.findMany({
        where: { userId },
        select: { provider: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
    ]);
    const enabledProviders: OAuthProvider[] = [];
    if (this.registry.get("google")) enabledProviders.push("google");
    if (this.registry.get("github")) enabledProviders.push("github");
    return {
      accounts: accounts.map((a) => ({
        provider: a.provider,
        createdAt: a.createdAt.toISOString(),
      })),
      hasPassword: Boolean(user?.passwordHash),
      enabledProviders,
    };
  }

  async handleBindCallback(args: {
    userId: string;
    provider: OAuthProvider;
    code: string;
    redirectUri: string;
  }): Promise<void> {
    const adapter = this.registry.get(args.provider);
    if (!adapter) {
      throw new OAuthProviderError(`provider ${args.provider} not enabled`);
    }
    const info = await adapter.exchange(args.code, args.redirectUri);

    const existing = await this.prisma.account.findUnique({
      where: {
        provider_providerId: {
          provider: args.provider,
          providerId: info.providerId,
        },
      },
    });
    if (existing) {
      if (existing.userId === args.userId) return; // 幂等：本来就绑在自己名下
      throw new OAuthAccountTakenError(args.provider);
    }

    // 同一用户如果之前绑过同 provider 的旧账号，先替换掉再写入新绑定
    await this.prisma.$transaction(async (tx) => {
      await tx.account.deleteMany({
        where: { userId: args.userId, provider: args.provider },
      });
      await tx.account.create({
        data: {
          id: `a_${ulid()}`,
          userId: args.userId,
          provider: args.provider,
          providerId: info.providerId,
        },
      });
    });
  }

  async unbindAccount(
    userId: string,
    provider: OAuthProvider,
  ): Promise<{ ok: true }> {
    const [user, accounts] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { passwordHash: true },
      }),
      this.prisma.account.findMany({
        where: { userId },
        select: { id: true, provider: true },
      }),
    ]);
    const target = accounts.find((a) => a.provider === provider);
    if (!target) return { ok: true };

    // 防止用户把唯一登录方式解绑导致彻底锁死
    if (!user?.passwordHash && accounts.length <= 1) {
      throw new Error("LAST_LOGIN_METHOD");
    }

    await this.prisma.account.deleteMany({
      where: { userId, provider },
    });
    return { ok: true };
  }
}

export class OAuthSuspendedError extends Error {
  readonly code = ERROR_CODES.USER_SUSPENDED;
  constructor() {
    super("Account suspended");
    this.name = "OAuthSuspendedError";
  }
}
