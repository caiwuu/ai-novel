import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import { ConfigService } from "@nestjs/config";
import * as crypto from "node:crypto";
import { Public } from "../../common/tenant.guard";
import { ACCESS_COOKIE } from "../auth/cookies";
import { JwtAuthService } from "../auth/jwt.service";
import { AuthGuardService } from "../auth/auth-guard.service";
import { AlipayService } from "../billing/alipay.service";
import { BillingService } from "../billing/billing.service";
import { OpsService, type SiteSettingsData } from "./ops.service";

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * 隐藏哈希入口的运营后台接口：/api/v1/k/:hash/*
 */
@Public()
@Controller("k/:hash")
export class OpsController {
  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtAuthService,
    private readonly ops: OpsService,
    private readonly billing: BillingService,
    private readonly alipay: AlipayService,
    private readonly authGuard: AuthGuardService,
  ) {}

  private assertAccess(
    hash: string,
    req: Request,
  ): { authBy: "email" | "key" | "single"; email?: string } {
    const expectedHash = (this.config.get<string>("OPS_HASH") ?? "").trim();
    if (!expectedHash || !hash || !safeEqual(hash, expectedHash)) {
      throw new NotFoundException();
    }

    const expectedKey = (this.config.get<string>("OPS_ACCESS_KEY") ?? "").trim();
    const sentKey = (req.header("x-ops-key") ?? "").trim();
    if (expectedKey && sentKey && safeEqual(sentKey, expectedKey)) {
      return { authBy: "key" };
    }

    const adminEmails = (this.config.get<string>("OPS_ADMIN_EMAILS") ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const token = req.cookies?.[ACCESS_COOKIE] as string | undefined;
    if (token && adminEmails.length > 0) {
      try {
        const claims = this.jwt.verifyAccessToken(token);
        if (claims.email && adminEmails.includes(claims.email.toLowerCase())) {
          return { authBy: "email", email: claims.email };
        }
      } catch {
        // ignore expired/invalid token
      }
    }

    if (this.config.get<string>("APP_MODE", "single") === "single") {
      return { authBy: "single" };
    }

    throw new UnauthorizedException({
      error: {
        code: "OPS_UNAUTHORIZED",
        message: "需要管理员身份或访问密钥",
      },
    });
  }

  @Get("overview")
  async overview(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Query("days") days?: string,
  ) {
    const identity = this.assertAccess(hash, req);
    const data = await this.ops.getOverview(days ? Number(days) : 14);
    return { ...data, identity };
  }

  @Get("users")
  async users(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Query("q") q?: string,
    @Query("plan") plan?: string,
    @Query("status") status?: string,
    @Query("sort") sort?: string,
    @Query("page") page?: string,
  ) {
    this.assertAccess(hash, req);
    return this.ops.listUsers({
      q,
      plan,
      status,
      sort,
      page: page ? Number(page) : 1,
    });
  }

  @Get("users/:id")
  async userDetail(
    @Param("hash") hash: string,
    @Param("id") id: string,
    @Req() req: Request,
  ) {
    this.assertAccess(hash, req);
    return this.ops.getUserDetail(id);
  }

  @Patch("users/:id")
  async updateUser(
    @Param("hash") hash: string,
    @Param("id") id: string,
    @Req() req: Request,
    @Body() body: { plan?: string; planExpiresAt?: string | null; isSuspended?: boolean },
  ) {
    this.assertAccess(hash, req);
    return this.ops.updateUser(id, body);
  }

  @Post("users/:id/revoke-sessions")
  async revokeSessions(
    @Param("hash") hash: string,
    @Param("id") id: string,
    @Req() req: Request,
  ) {
    this.assertAccess(hash, req);
    return this.ops.revokeUserSessions(id);
  }

  @Post("users/:id/reset-quota")
  async resetQuota(
    @Param("hash") hash: string,
    @Param("id") id: string,
    @Req() req: Request,
  ) {
    this.assertAccess(hash, req);
    return this.ops.resetUserTodayQuota(id);
  }

  @Get("works")
  async works(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Query("q") q?: string,
    @Query("status") status?: string,
    @Query("sort") sort?: string,
    @Query("page") page?: string,
  ) {
    this.assertAccess(hash, req);
    return this.ops.listWorks({
      q,
      status,
      sort,
      page: page ? Number(page) : 1,
    });
  }

  @Get("ai-tasks")
  async aiTasks(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Query("status") status?: string,
    @Query("type") type?: string,
    @Query("q") q?: string,
    @Query("limit") limit?: string,
  ) {
    this.assertAccess(hash, req);
    return this.ops.listRecentAiTasks({
      status,
      type,
      q,
      limit: limit ? Number(limit) : 60,
    });
  }

  @Get("system")
  async system(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    return this.ops.getSystemHealth();
  }

  @Post("system/test-email")
  async testEmail(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Body() body: { to?: string },
  ) {
    this.assertAccess(hash, req);
    return this.ops.sendTestEmail(body?.to ?? "");
  }

  @Get("settings")
  async getSettings(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    const settings = await this.ops.getSiteSettings();
    const runtime = this.ops.getRuntimeInfo();
    return { settings, runtime };
  }

  @Patch("settings")
  async updateSettings(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Body() body: Partial<SiteSettingsData>,
  ) {
    this.assertAccess(hash, req);
    const settings = await this.ops.updateSiteSettings(body);
    return { settings };
  }

  @Get("settings/security")
  async getSecuritySettings(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    return this.authGuard.getMaskedSecurityConfig();
  }

  @Patch("settings/security")
  async updateSecuritySettings(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    const body = (req.body && typeof req.body === "object"
      ? req.body
      : {}) as Record<string, unknown>;
    return this.authGuard.saveSecurityConfig({
      powEnabled:
        typeof body.powEnabled === "boolean" ? body.powEnabled : undefined,
      powDifficulty:
        typeof body.powDifficulty === "number"
          ? body.powDifficulty
          : typeof body.powDifficulty === "string" && body.powDifficulty
            ? Number(body.powDifficulty)
            : undefined,
      turnstileEnabled:
        typeof body.turnstileEnabled === "boolean"
          ? body.turnstileEnabled
          : undefined,
      turnstileSiteKey:
        typeof body.turnstileSiteKey === "string"
          ? body.turnstileSiteKey
          : undefined,
      turnstileSecretKey:
        typeof body.turnstileSecretKey === "string"
          ? body.turnstileSecretKey
          : undefined,
    });
  }

  // =========================================================================
  // 财务与支付宝当面付配置
  // =========================================================================

  @Get("billing/overview")
  async billingOverview(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    return this.billing.getAdminBillingOverview();
  }

  @Get("billing/orders")
  async billingOrders(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Query("status") status?: string,
    @Query("q") q?: string,
    @Query("limit") limit?: string,
  ) {
    this.assertAccess(hash, req);
    return this.billing.listAdminOrders({
      status,
      q,
      limit: limit ? Number(limit) : 50,
    });
  }

  @Post("billing/orders/:outTradeNo/sync")
  async syncBillingOrder(
    @Param("hash") hash: string,
    @Param("outTradeNo") outTradeNo: string,
    @Req() req: Request,
  ) {
    this.assertAccess(hash, req);
    return this.billing.queryOrder("", outTradeNo, true);
  }

  @Patch("billing/alipay")
  async updateAlipayConfig(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    const body = (req.body && typeof req.body === "object"
      ? req.body
      : {}) as Record<string, unknown>;
    return this.alipay.saveConfig({
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      appId: typeof body.appId === "string" ? body.appId : undefined,
      appPrivateKey:
        typeof body.appPrivateKey === "string" ? body.appPrivateKey : undefined,
      alipayPublicKey:
        typeof body.alipayPublicKey === "string" ? body.alipayPublicKey : undefined,
      sandbox: typeof body.sandbox === "boolean" ? body.sandbox : undefined,
      notifyUrl: typeof body.notifyUrl === "string" ? body.notifyUrl : undefined,
      qrTtlSec:
        typeof body.qrTtlSec === "number"
          ? body.qrTtlSec
          : typeof body.qrTtlSec === "string" && body.qrTtlSec
            ? Number(body.qrTtlSec)
            : undefined,
    });
  }

  @Post("billing/alipay/test")
  async testAlipayConfig(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    return this.alipay.testConnectivity();
  }

  @Get("billing/plans")
  async getBillingPlans(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    return this.billing.getAdminPlansAndQuotas();
  }

  @Patch("billing/plans")
  async saveBillingPlans(@Param("hash") hash: string, @Req() req: Request) {
    this.assertAccess(hash, req);
    const body = (req.body && typeof req.body === "object"
      ? req.body
      : {}) as Record<string, unknown>;
    return this.billing.saveAdminPlansAndQuotas(body as Parameters<BillingService["saveAdminPlansAndQuotas"]>[0]);
  }
}
