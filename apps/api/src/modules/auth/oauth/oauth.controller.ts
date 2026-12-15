/**
 * §10.4 OAuth Controller
 *
 * 路由：
 *   GET /auth/oauth/:provider                 — 起跳到 provider 授权页（302）
 *   GET /auth/oauth/:provider/callback        — provider 回调，落 cookie 并跳前端（302）
 *
 * 设计要点：
 *   - 全部 @Public：本身就是登录前的入口；TenantGuard 不应拦
 *   - callback 不返 JSON，而是 302 回前端：
 *       成功 → ${OAUTH_FRONTEND_BASE_URL}${nextUrl ?? "/"}
 *       失败 → ${OAUTH_FRONTEND_BASE_URL}/login?error=<code>&email=<可选>
 *     这样浏览器流程是闭环的、用户感知最自然
 *   - mock 模式下 GET /auth/oauth/mock?as=foo@bar.com 可以快速测三种分支
 */
import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { ConfigService } from "@nestjs/config";
import { ERROR_CODES, type OAuthProvider } from "@ai-novel/shared";
import { getTenant } from "../../../common/tenant-context";
import { Public } from "../../../common/tenant.guard";
import {
  ACCESS_COOKIE,
  setAccessCookie,
  setRefreshCookie,
} from "../cookies";
import { JwtAuthService } from "../jwt.service";
import {
  OAuthService,
  OAuthAccountTakenError,
  OAuthEmailExistsError,
  OAuthSuspendedError,
} from "./oauth.service";
import {
  OAuthProviderRegistry,
  OAuthProviderError,
} from "./providers";

const ALLOWED: ReadonlySet<OAuthProvider> = new Set(["google", "github", "mock"]);

@Controller("auth/oauth")
export class OAuthController {
  constructor(
    private readonly config: ConfigService,
    private readonly registry: OAuthProviderRegistry,
    private readonly oauth: OAuthService,
    private readonly jwt: JwtAuthService,
  ) {}

  // -------------------------------------------------------------------------
  // GET /auth/oauth/accounts — 当前登录用户已绑定的第三方账号（需登录）
  // -------------------------------------------------------------------------

  @Get("accounts")
  async listAccounts(@Req() req: Request) {
    const { userId } = getTenant(req);
    return this.oauth.listBoundAccounts(userId);
  }

  // -------------------------------------------------------------------------
  // DELETE /auth/oauth/accounts/:provider — 解绑第三方账号（需登录）
  // -------------------------------------------------------------------------

  @Delete("accounts/:provider")
  async unbindAccount(
    @Param("provider") providerRaw: string,
    @Req() req: Request,
  ) {
    if (!ALLOWED.has(providerRaw as OAuthProvider)) {
      throw new BadRequestException({
        error: { code: ERROR_CODES.VALIDATION_FAILED, message: "不支持的登录方式" },
      });
    }
    const { userId } = getTenant(req);
    try {
      return await this.oauth.unbindAccount(userId, providerRaw as OAuthProvider);
    } catch (e) {
      if ((e as Error).message === "LAST_LOGIN_METHOD") {
        throw new BadRequestException({
          error: {
            code: ERROR_CODES.VALIDATION_FAILED,
            message: "这是你唯一的登录方式，请先绑定其他账号后再解绑",
          },
        });
      }
      throw e;
    }
  }

  // -------------------------------------------------------------------------
  // GET /auth/oauth/bind/:provider — 已登录用户发起第三方账号绑定（302）
  // -------------------------------------------------------------------------

  @Public()
  @Get("bind/:provider")
  async startBind(
    @Param("provider") providerRaw: string,
    @Query("next") nextRaw: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!this.ensureSaasOr302(res)) return;
    const provider = this.parseProviderOr302(providerRaw, res);
    if (!provider) return;

    const token = req.cookies?.[ACCESS_COOKIE] as string | undefined;
    if (!token) {
      res.redirect(this.buildFrontendUrl("/login"));
      return;
    }
    let userId: string;
    try {
      const claims = this.jwt.verifyAccessToken(token);
      userId = claims.sub;
    } catch {
      res.redirect(this.buildFrontendUrl("/login"));
      return;
    }

    const adapter = this.registry.get(provider);
    if (!adapter) {
      return this.redirectBindResult(res, sanitizeNext(nextRaw), provider, "disabled");
    }

    const next = sanitizeNext(nextRaw) ?? "/";
    const state = this.oauth.signState(provider, next, userId);
    const redirectUri = this.buildRedirectUri(provider);
    res.redirect(adapter.buildAuthUrl(state, redirectUri));
  }

  // -------------------------------------------------------------------------
  // GET /auth/oauth/:provider — 起跳到 provider 授权页
  // -------------------------------------------------------------------------

  @Public()
  @Get(":provider")
  async start(
    @Param("provider") providerRaw: string,
    @Query("next") nextRaw: string | undefined,
    @Query("as") asEmail: string | undefined, // 仅 mock provider 用：自定义返哪个 email
    @Res() res: Response,
  ): Promise<void> {
    if (!this.ensureSaasOr302(res)) return;
    const provider = this.parseProviderOr302(providerRaw, res);
    if (!provider) return;
    const adapter = this.registry.get(provider);
    if (!adapter) {
      // mock 没开 / Google&GitHub 没配 client_id
      return this.redirectError(res, ERROR_CODES.OAUTH_PROVIDER_DISABLED);
    }

    const next = sanitizeNext(nextRaw);
    const state = this.oauth.signState(provider, next);
    const redirectUri = this.buildRedirectUri(provider);
    let authUrl = adapter.buildAuthUrl(state, redirectUri);

    // mock 提供 ?as=email@x.com 自定义身份的便捷入口（仅 mock）
    if (provider === "mock" && asEmail) {
      const u = new URL(authUrl);
      u.searchParams.set("code", `mock:${asEmail.toLowerCase()}`);
      authUrl = u.toString();
    }

    res.redirect(authUrl);
  }

  // -------------------------------------------------------------------------
  // GET /auth/oauth/:provider/callback — provider 回调
  // -------------------------------------------------------------------------

  @Public()
  @Get(":provider/callback")
  async callback(
    @Param("provider") providerRaw: string,
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") providerError: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!this.ensureSaasOr302(res)) return;
    const provider = this.parseProviderOr302(providerRaw, res);
    if (!provider) return;

    // 用户在 provider 页拒绝授权
    if (providerError) {
      return this.redirectError(res, ERROR_CODES.OAUTH_PROVIDER_ERROR);
    }
    if (!code || !state) {
      return this.redirectError(res, ERROR_CODES.OAUTH_PROVIDER_ERROR);
    }

    // state 校验
    let parsed;
    try {
      parsed = this.oauth.verifyState(state, provider);
    } catch {
      return this.redirectError(res, ERROR_CODES.OAUTH_STATE_INVALID);
    }

    // 绑定流程：parsed.b 带发起绑定的 userId，不覆盖现有登录态
    if (parsed.b) {
      try {
        await this.oauth.handleBindCallback({
          userId: parsed.b,
          provider,
          code,
          redirectUri: this.buildRedirectUri(provider),
        });
        return this.redirectBindResult(res, parsed.n ?? "/", provider, "ok");
      } catch (err) {
        if (err instanceof OAuthAccountTakenError) {
          return this.redirectBindResult(res, parsed.n ?? "/", provider, "taken");
        }
        // eslint-disable-next-line no-console
        console.error("[oauth] bind error:", err);
        return this.redirectBindResult(res, parsed.n ?? "/", provider, "error");
      }
    }

    try {
      const result = await this.oauth.handleCallback({
        provider,
        code,
        redirectUri: this.buildRedirectUri(provider),
        nextUrl: parsed.n ?? null,
        userAgent: req.get("user-agent") ?? null,
        ip: req.ip ?? null,
      });

      setAccessCookie(res, result.accessToken);
      // OAuth 默认 remember=true（30d）
      setRefreshCookie(res, result.refreshToken, true);

      const target = this.buildFrontendUrl(result.nextUrl ?? "/");
      res.redirect(target);
    } catch (err) {
      if (err instanceof OAuthEmailExistsError) {
        return this.redirectError(
          res,
          ERROR_CODES.OAUTH_EMAIL_EXISTS,
          err.email,
        );
      }
      if (err instanceof OAuthSuspendedError) {
        return this.redirectError(res, ERROR_CODES.USER_SUSPENDED);
      }
      if (err instanceof OAuthProviderError) {
        // 真上游错误日志写后端，前端给个统一码
        // eslint-disable-next-line no-console
        console.error("[oauth] provider error:", err.message);
        return this.redirectError(res, ERROR_CODES.OAUTH_PROVIDER_ERROR);
      }
      // 兜底
      // eslint-disable-next-line no-console
      console.error("[oauth] unexpected error:", err);
      return this.redirectError(res, ERROR_CODES.OAUTH_PROVIDER_ERROR);
    }
  }

  // -------------------------------------------------------------------------
  // helpers
  // -------------------------------------------------------------------------

  /**
   * 这两个路由是**浏览器导航入口**，不是 XHR：抛异常会让用户停在一个显示原始
   * JSON 的白页上、且没有任何回到应用的路。所以一切失败都必须 302 回登录页，
   * 由前端的 OAuthErrorBanner 按 code 解释。
   */
  private parseProviderOr302(s: string, res: Response): OAuthProvider | null {
    if (!ALLOWED.has(s as OAuthProvider)) {
      this.redirectError(res, ERROR_CODES.OAUTH_PROVIDER_DISABLED);
      return null;
    }
    return s as OAuthProvider;
  }

  private getMode(): "single" | "saas" {
    return (this.config.get<string>("APP_MODE", "single") as "single" | "saas");
  }

  private ensureSaasOr302(res: Response): boolean {
    if (this.getMode() === "saas") return true;
    this.redirectError(res, ERROR_CODES.AUTH_NOT_AVAILABLE);
    return false;
  }

  private buildRedirectUri(provider: OAuthProvider): string {
    const base =
      this.config.get<string>("OAUTH_CALLBACK_BASE_URL") || "http://localhost:4000";
    return `${base.replace(/\/$/, "")}/api/v1/auth/oauth/${provider}/callback`;
  }

  private buildFrontendUrl(path: string): string {
    const base =
      this.config.get<string>("OAUTH_FRONTEND_BASE_URL") || "http://localhost:3000";
    const safe = path.startsWith("/") ? path : `/${path}`;
    return `${base.replace(/\/$/, "")}${safe}`;
  }

  private redirectBindResult(
    res: Response,
    nextPath: string | null,
    provider: OAuthProvider,
    status: "ok" | "taken" | "disabled" | "error",
  ): void {
    const u = new URL(this.buildFrontendUrl(nextPath ?? "/"));
    u.searchParams.set("oauth_bind", status);
    u.searchParams.set("provider", provider);
    res.redirect(u.toString());
  }

  private redirectError(
    res: Response,
    code: string,
    email?: string,
  ): void {
    const u = new URL(this.buildFrontendUrl("/login"));
    u.searchParams.set("error", code);
    if (email) u.searchParams.set("email", email);
    res.redirect(u.toString());
  }
}

/**
 * 防开放重定向：next 必须是站内相对路径（以 / 开头，不以 // 或 /\ 开头）
 */
function sanitizeNext(raw: string | undefined): string | null {
  if (!raw) return null;
  if (!raw.startsWith("/")) return null;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return null;
  if (raw.length > 256) return null;
  return raw;
}
