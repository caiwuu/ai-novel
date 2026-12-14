/**
 * GET /quota/usage
 *
 * 给前端 Settings → 使用情况卡片用。
 *
 * 路由放在 /quota 而不是 /auth/usage：
 *   - usage 是产品维度的"配额信息"，不属于 auth 范畴
 *   - 单机模式也开放这个 GET（直接返 free plan 的格式 + 全 0），让前端不需要 mode 分叉
 */
import { Controller, Get, Req } from "@nestjs/common";
import type { Request } from "express";
import { ConfigService } from "@nestjs/config";
import type { QuotaUsageResponse } from "@ai-novel/shared";
import { getTenant } from "../../common/tenant-context";
import { QuotaService } from "./quota.service";

@Controller("quota")
export class QuotaController {
  constructor(
    private readonly quota: QuotaService,
    private readonly config: ConfigService,
  ) {}

  @Get("usage")
  async usage(@Req() req: Request): Promise<QuotaUsageResponse> {
    const { userId } = getTenant(req);
    const data = await this.quota.getUsage(userId);
    return data as QuotaUsageResponse;
  }
}
