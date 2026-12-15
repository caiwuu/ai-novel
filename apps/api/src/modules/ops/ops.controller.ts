import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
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
import { OpsService, type SiteSettingsData } from "./ops.service";

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * 隐藏哈希入口的运营后台接口：/api/v1/k/:hash/*
 *
 * 两层防护：
 * 1) URL 哈希校验：hash 与环境变量 OPS_HASH 不一致（或未配置）一律返 404，不暴露路由存在。
 * 2) 身份校验：满足其一即放行——
 *    - 请求头 x-ops-key 匹配 OPS_ACCESS_KEY；
 *    - 当前登录 Cookie 的邮箱在 OPS_ADMIN_EMAILS 白名单中；
 *    - APP_MODE=single 本地单机模式。
 */
@Public()
@Controller("k/:hash")
export class OpsController {
  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtAuthService,
    private readonly ops: OpsService,
  ) {}

  private assertAccess(hash: string, req: Request): { authBy: "email" | "key" | "single"; email?: string } {
    const expectedHash = (this.config.get<string>("OPS_HASH") ?? "").trim();
    if (!expectedHash || !hash || !safeEqual(hash, expectedHash)) {
      throw new NotFoundException();
    }

    // 方式 1：请求头 x-ops-key
    const expectedKey = (this.config.get<string>("OPS_ACCESS_KEY") ?? "").trim();
    const sentKey = (req.header("x-ops-key") ?? "").trim();
    if (expectedKey && sentKey && safeEqual(sentKey, expectedKey)) {
      return { authBy: "key" };
    }

    // 方式 2：已登录管理员邮箱白名单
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
        // token 过期或无效，继续走未授权分支
      }
    }

    // 方式 3：本地单机开发模式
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
  async overview(@Param("hash") hash: string, @Req() req: Request) {
    const identity = this.assertAccess(hash, req);
    const data = await this.ops.getOverview();
    return { ...data, identity };
  }

  @Get("users")
  async users(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Query("q") q?: string,
    @Query("plan") plan?: string,
    @Query("status") status?: string,
    @Query("page") page?: string,
  ) {
    this.assertAccess(hash, req);
    return this.ops.listUsers({
      q,
      plan,
      status,
      page: page ? Number(page) : 1,
    });
  }

  @Patch("users/:id")
  async updateUser(
    @Param("hash") hash: string,
    @Param("id") id: string,
    @Req() req: Request,
    @Body() body: { plan?: string; isSuspended?: boolean },
  ) {
    this.assertAccess(hash, req);
    return this.ops.updateUser(id, body);
  }

  @Get("ai-tasks")
  async aiTasks(
    @Param("hash") hash: string,
    @Req() req: Request,
    @Query("status") status?: string,
    @Query("limit") limit?: string,
  ) {
    this.assertAccess(hash, req);
    return this.ops.listRecentAiTasks({
      status,
      limit: limit ? Number(limit) : 50,
    });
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
}
