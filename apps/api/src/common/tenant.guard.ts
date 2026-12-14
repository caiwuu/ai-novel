import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import { ERROR_CODES } from "@ai-novel/shared";
import { setTenant } from "./tenant-context";
import { JwtAuthService } from "../modules/auth/jwt.service";
import { ACCESS_COOKIE } from "../modules/auth/cookies";

/**
 * 装饰器：标记某个路由不需要鉴权（如 /health、/auth/login）。
 * 在 saas 模式下：@Public 路由会跳过 JWT 校验，但仍然 setTenant 一个"匿名"上下文。
 */
export const PUBLIC_ROUTE = "public_route";
export const Public = () => SetMetadata(PUBLIC_ROUTE, true);

/**
 * TenantGuard 在 APP_GUARD 全局生效。
 *
 * single 模式：所有请求注入 userId='local'，跳过任何校验。
 * saas 模式：
 *   - @Public 路由：不强制校验，但如果 cookie 有合法 access token 也会解出 userId（便于 /auth/me 复用）
 *   - 非 public 路由：必须有合法 access token，否则 401
 *   - access 过期 / 不合法 → 抛 401 + TOKEN_EXPIRED / TOKEN_INVALID，前端拿到后调 /auth/refresh
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    private readonly jwt: JwtAuthService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);

    const req = context.switchToHttp().getRequest<Request>();
    const mode = this.config.get<string>("APP_MODE", "single");

    if (mode === "single") {
      setTenant(req, { userId: "local", isLocal: true });
      return true;
    }

    // ----- saas 模式 -----
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const accessToken = cookies[ACCESS_COOKIE];
    if (accessToken) {
      try {
        const payload = this.jwt.verifyAccessToken(accessToken);
        // §10.5 软封：access token 内 s=1 → 立即拒绝（除 logout 外全拒）
        // logout 也允许通过：被封用户该有"自己登出"的权利，让 cookie 能被清掉
        if (payload.s === 1) {
          // /auth/logout 是 @Public，前面 isPublic 在 catch 块里处理；这里只处理"已认证但封号"
          const isLogoutRoute =
            req.method === "POST" && req.url.includes("/auth/logout");
          if (!isLogoutRoute) {
            throw new UnauthorizedException({
              error: {
                code: ERROR_CODES.USER_SUSPENDED,
                message: "账号已被停用，请联系支持",
              },
            });
          }
        }
        setTenant(req, { userId: payload.sub, isLocal: false });
        return true;
      } catch (err) {
        // UnauthorizedException 直接外抛（比如 USER_SUSPENDED）
        if (err instanceof UnauthorizedException) throw err;
        // public 路由解不出 token 也允许通过（如 /auth/login 显然没 cookie）
        if (isPublic) {
          return true;
        }
        const isExpired =
          err instanceof Error && err.message.includes("expired");
        throw new UnauthorizedException({
          error: {
            code: isExpired
              ? ERROR_CODES.TOKEN_EXPIRED
              : ERROR_CODES.TOKEN_INVALID,
            message: isExpired
              ? "登录已过期，请刷新页面重试"
              : "未登录或登录态无效",
          },
        });
      }
    }

    // 没 cookie：public 通行，非 public 401
    if (isPublic) {
      return true;
    }
    throw new UnauthorizedException({
      error: {
        code: ERROR_CODES.UNAUTHORIZED,
        message: "请先登录",
      },
    });
  }
}
