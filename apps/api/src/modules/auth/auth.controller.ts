/**
 * §2.0 Auth Controller — M6.1 邮箱密码版本。
 *
 * 路由设计：
 *   - GET  /auth/me      — 任何模式都可用（single 返 local user，saas 必须有合法 cookie）
 *   - POST /auth/register, /login, /logout, /refresh — 仅 saas 模式有效；single 模式访问返 AUTH_NOT_AVAILABLE
 *
 * 设计要点：
 *   - 所有写路由都先经过 mode 检查（this.assertSaasMode），把"单机模式不该挂的路由"在业务层兜住
 *     （避免 ConfigService 改动后忘记同步移除路由）
 *   - register / login 都不直接返 token；token 通过 httpOnly cookie 设入
 *   - SaaS 模式下 /me 复用 TenantGuard 已经解出的 userId（M6.1 second part 改造 TenantGuard）
 *   - register 之后不自动登录（先发邮箱验证邮件是 SaaS 通常做法；这里 MVP 简化：让前端紧跟一个 login 调用）
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { ConfigService } from "@nestjs/config";
import {
  ERROR_CODES,
  type AuthSuccessResponse,
  type MeResponse,
} from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { getTenant } from "../../common/tenant-context";
import { Public } from "../../common/tenant.guard";
import { AuthService } from "./auth.service";
import { AuthGuardService } from "./auth-guard.service";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  clearAuthCookies,
  setAccessCookie,
  setRefreshCookie,
} from "./cookies";
import { ForgotPasswordDto, LoginDto, RegisterDto, ResetPasswordDto } from "./dto";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly authService: AuthService,
    private readonly authGuard: AuthGuardService,
  ) {}

  // -------------------------------------------------------------------------
  // GET /auth/me — 任何模式都可用
  // -------------------------------------------------------------------------

  @Get("me")
  async me(@Req() req: Request): Promise<MeResponse> {
    const { userId } = getTenant(req);
    const mode = this.getMode();

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.UNAUTHORIZED,
          message: `User ${userId} not found. Did you run seed?`,
        },
      });
    }

    const rawPlan = (user.plan as "free" | "pro" | "team") ?? "free";
    const isExpired =
      rawPlan !== "free" &&
      user.planExpiresAt &&
      user.planExpiresAt.getTime() < Date.now();
    const effectivePlan = isExpired ? "free" : rawPlan;

    return {
      id: user.id,
      email: user.email,
      name: user.displayName ?? "本地作者",
      avatarUrl: user.avatarUrl,
      mode,
      ...(mode === "saas"
        ? {
            plan: effectivePlan,
            planExpiresAt:
              effectivePlan !== "free" && user.planExpiresAt
                ? user.planExpiresAt.toISOString()
                : null,
            emailVerified: !!user.emailVerifiedAt,
          }
        : {}),
    };
  }

  // -------------------------------------------------------------------------
  // GET /auth/challenge — 签发 PoW + 滑块人机验证挑战
  // -------------------------------------------------------------------------

  @Public()
  @Get("challenge")
  async challenge() {
    return this.authGuard.issueChallenge();
  }

  // -------------------------------------------------------------------------
  // POST /auth/register
  // -------------------------------------------------------------------------

  @Public()
  @Post("register")
  @HttpCode(HttpStatus.CREATED)
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ id: string; email: string; user: AuthSuccessResponse["user"] }> {
    this.assertSaasMode();
    await this.authGuard.verifyProof(dto, req.ip);
    const u = await this.authService.register(dto);
    // 注册成功后直接签发会话 cookie，避免前端再二次触发登录验证码
    const session = await this.authService.login({
      email: dto.email,
      password: dto.password,
      remember: true,
      userAgent: req.get("user-agent") ?? undefined,
      ip: req.ip,
    });
    setAccessCookie(res, session.accessToken);
    setRefreshCookie(res, session.refreshToken, true);
    return {
      id: u.id,
      email: u.email,
      user: {
        id: session.user.id,
        email: session.user.email,
        name: session.user.displayName ?? session.user.email.split("@")[0],
        avatarUrl: session.user.avatarUrl,
        mode: "saas",
      },
    };
  }

  // -------------------------------------------------------------------------
  // POST /auth/login
  // -------------------------------------------------------------------------

  @Public()
  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSuccessResponse> {
    this.assertSaasMode();
    await this.authGuard.verifyProof(dto, req.ip);
    const r = await this.authService.login({
      email: dto.email,
      password: dto.password,
      remember: !!dto.remember,
      userAgent: req.get("user-agent") ?? undefined,
      ip: req.ip,
    });

    setAccessCookie(res, r.accessToken);
    setRefreshCookie(res, r.refreshToken, !!dto.remember);

    return {
      user: {
        id: r.user.id,
        email: r.user.email,
        name: r.user.displayName ?? r.user.email.split("@")[0],
        avatarUrl: r.user.avatarUrl,
        mode: "saas",
      },
    };
  }

  // -------------------------------------------------------------------------
  // POST /auth/logout — 撤销 session 并清 cookie
  // -------------------------------------------------------------------------

  @Public()
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    this.assertSaasMode();
    const refreshToken = (req.cookies?.[REFRESH_COOKIE] as string | undefined) ?? null;
    await this.authService.logout(refreshToken);
    clearAuthCookies(res);
  }

  // -------------------------------------------------------------------------
  // POST /auth/refresh — 用 refresh cookie 换新的 access + refresh
  // -------------------------------------------------------------------------

  @Public()
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSuccessResponse> {
    this.assertSaasMode();
    const refreshToken = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (!refreshToken) {
      throw new ServiceUnavailableException({
        error: {
          code: ERROR_CODES.TOKEN_EXPIRED,
          message: "缺少 refresh token，请重新登录",
        },
      });
    }
    const r = await this.authService.refresh(refreshToken);
    setAccessCookie(res, r.accessToken);
    // 旋转后 remember 状态在 refresh 时取决于原 session 的剩余期；
    // 简化处理：保持 30d 候选区间（refresh 时其实已经在 service 里维持原 expiresAt）
    setRefreshCookie(res, r.refreshToken, true);
    return {
      user: {
        id: r.user.id,
        email: r.user.email,
        name: r.user.displayName ?? r.user.email.split("@")[0],
        avatarUrl: r.user.avatarUrl,
        mode: "saas",
      },
    };
  }

  // -------------------------------------------------------------------------
  // 找回密码（saas 模式；需要配置 SMTP）
  // -------------------------------------------------------------------------

  /** 登录页据此决定「忘记密码」是表单还是说明文字；任何模式都可访问 */
  @Public()
  @Get("capabilities")
  capabilities(): { mode: "single" | "saas"; passwordReset: boolean } {
    const mode = this.getMode();
    return { mode, passwordReset: mode === "saas" && this.authService.passwordResetEnabled };
  }

  @Public()
  @Post("forgot-password")
  @HttpCode(HttpStatus.ACCEPTED)
  async forgotPassword(@Body() dto: ForgotPasswordDto): Promise<{ ok: true }> {
    this.assertSaasMode();
    await this.authService.requestPasswordReset(dto.email);
    return { ok: true };
  }

  @Public()
  @Post("reset-password")
  @HttpCode(HttpStatus.OK)
  async resetPassword(@Body() dto: ResetPasswordDto): Promise<{ ok: true }> {
    this.assertSaasMode();
    await this.authService.resetPassword(dto.token, dto.password);
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // 工具
  // -------------------------------------------------------------------------

  private getMode(): "single" | "saas" {
    return (this.config.get<string>("APP_MODE", "single") as "single" | "saas");
  }

  /**
   * 单机模式禁止访问写路由。返 503 + AUTH_NOT_AVAILABLE，前端按 code 显示
   * "当前为单机模式，无需登录"。
   *
   * 选 503 而不是 404 是因为 404 容易让人以为路由配置错了；
   * 503 + 业务码更明确表达"功能在当前部署形态下不可用"。
   */
  private assertSaasMode(): void {
    if (this.getMode() !== "saas") {
      throw new ServiceUnavailableException({
        error: {
          code: ERROR_CODES.AUTH_NOT_AVAILABLE,
          message: "当前为单机模式，无需登录",
        },
      });
    }
  }
}
