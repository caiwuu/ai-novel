import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { AiHistoryService } from "./ai-history.service";
import type {
  AITaskHistoryDetail,
  AITaskHistoryItem,
  AITaskHistoryStats,
  AITaskStatus,
  CursorPage,
  RerunAITaskResponse,
} from "@ai-novel/shared";

@Controller()
export class AiHistoryController {
  constructor(private readonly history: AiHistoryService) {}

  /** 顶部统计带 */
  @Get("users/me/ai-tasks/stats")
  async stats(@Req() req: Request): Promise<AITaskHistoryStats> {
    const { userId } = getTenant(req);
    return this.history.stats(userId);
  }

  /** 列表 */
  @Get("users/me/ai-tasks")
  async list(
    @Req() req: Request,
    @Query("category") category: string | undefined,
    @Query("type") type: string | undefined,
    @Query("status") status: AITaskStatus | undefined,
    @Query("workId") workId: string | undefined,
    @Query("since") since: string | undefined,
    @Query("until") until: string | undefined,
    @Query("parentOnly") parentOnly: string | undefined,
    @Query("includeHidden") includeHidden: string | undefined,
    @Query("cursor") cursor: string | undefined,
    @Query("limit") limit: string | undefined,
  ): Promise<CursorPage<AITaskHistoryItem>> {
    const { userId } = getTenant(req);
    return this.history.list(userId, {
      category,
      type,
      status,
      workId,
      since,
      until,
      parentOnly: parentOnly === "true" || parentOnly === "1",
      includeHidden: includeHidden === "true" || includeHidden === "1",
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  /** 详情（含完整 input / output / error） */
  @Get("users/me/ai-tasks/:id")
  async detail(
    @Req() req: Request,
    @Param("id") id: string,
  ): Promise<AITaskHistoryDetail> {
    const { userId } = getTenant(req);
    return this.history.detail(userId, id);
  }

  /** 重跑：复用 input 创建一个新任务 */
  @Post("ai-tasks/:id/rerun")
  async rerun(
    @Req() req: Request,
    @Param("id") id: string,
  ): Promise<RerunAITaskResponse> {
    const { userId } = getTenant(req);
    return this.history.rerun(userId, id);
  }

  /** 隐藏：仅前端隐藏，不真实删除 */
  @Post("ai-tasks/:id/hide")
  async hide(
    @Req() req: Request,
    @Param("id") id: string,
  ): Promise<{ hidden: boolean }> {
    const { userId } = getTenant(req);
    return this.history.hide(userId, id);
  }
}
