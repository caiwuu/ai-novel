/**
 * JWT 签发与校验封装。
 *
 * §10.2 / D9：
 *   - Access Token：JWT，15 分钟过期，httpOnly + Secure + SameSite=Lax
 *   - Refresh Token：随机 32 字节（不是 JWT），hash 后落 Session.refreshHash，
 *                    30 天 / 勾"记住我"为前提，否则 12h
 *
 * 这里只负责 Access Token 的签发 / 校验。Refresh Token 在 SessionService 里管理。
 */
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as jwt from "jsonwebtoken";
import * as crypto from "node:crypto";

export interface AccessTokenPayload {
  sub: string; // userId
  email: string;
  /**
   * §10.5 / D9 软封标记。
   *
   * 我们不在 TenantGuard 里查 DB 的 isSuspended（会让所有请求都多一次 SELECT），
   * 而是把它在签发 access token 时编进 payload。
   * - access TTL 15min：极端情况下封号最迟 15min 生效（可接受）
   * - 想立即生效：管理员同时 revoke 该 user 的所有 session，下次 refresh 即拒绝
   */
  s?: 1; // 仅当 isSuspended=true 时存在（省空间）
  iat?: number;
  exp?: number;
}

const ACCESS_TTL_SECONDS = 15 * 60; // 15 min

@Injectable()
export class JwtAuthService {
  private readonly secret: string;

  constructor(private readonly config: ConfigService) {
    // 与 settings/cipher.ts 同来源；缺省时使用 deterministic fallback（仅开发期）。
    // saas 模式下若 APP_SECRET 为空 → 启动失败由 main.ts 提前校验更友好。
    const raw =
      this.config.get<string>("APP_SECRET") ||
      "ai-novel-dev-fallback-key-please-set-APP_SECRET-in-production";
    // 用 sha256 派生固定 32 字节密钥，避免短 APP_SECRET 直接做 HS256 密钥不达标
    this.secret = crypto.createHash("sha256").update(raw).digest("hex");
  }

  signAccessToken(
    userId: string,
    email: string,
    opts: { isSuspended?: boolean } = {},
  ): {
    token: string;
    expiresAt: Date;
  } {
    const payload: AccessTokenPayload = { sub: userId, email };
    if (opts.isSuspended) payload.s = 1;
    const token = jwt.sign(payload, this.secret, {
      algorithm: "HS256",
      expiresIn: ACCESS_TTL_SECONDS,
      issuer: "ai-novel",
    });
    const expiresAt = new Date(Date.now() + ACCESS_TTL_SECONDS * 1000);
    return { token, expiresAt };
  }

  /**
   * 校验 access token；过期 / 无效都抛 Error，调用方按业务码包装成 401。
   */
  verifyAccessToken(token: string): AccessTokenPayload {
    const decoded = jwt.verify(token, this.secret, {
      algorithms: ["HS256"],
      issuer: "ai-novel",
    });
    if (typeof decoded === "string" || !("sub" in decoded)) {
      throw new Error("Invalid token payload");
    }
    return decoded as AccessTokenPayload;
  }

  /**
   * 生成 32 字节随机 refresh token（明文返给客户端 cookie），并返回其 sha256 hash 用于落库。
   * 落库不存明文是为了即便数据库泄露也不能被直接拿去登录。
   */
  generateRefreshToken(): { token: string; hash: string } {
    const buf = crypto.randomBytes(32);
    const token = buf.toString("base64url");
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    return { token, hash };
  }

  hashRefreshToken(token: string): string {
    return crypto.createHash("sha256").update(token).digest("hex");
  }
}
