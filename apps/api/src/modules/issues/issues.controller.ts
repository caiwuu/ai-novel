import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { PrismaService } from "../../prisma/prisma.service";
import { getTenant } from "../../common/tenant-context";
import { IssuesService } from "./issues.service";
import { ReportsService } from "./reports.service";
import { enqueueChapterCheck } from "../ai-tasks/enqueue-chapter-check";
import { enqueueAnalyzeFull } from "../ai-tasks/enqueue-analyze-full";
import { QuotaService } from "../quota/quota.service";
import type {
  ConsistencyIssueDTO,
  IssueLevel,
  IssueScope,
  RunAnalyzeResponse,
  RunChapterCheckResponse,
  UpdateIssueInput,
} from "@ai-novel/shared";

@Controller()
export class IssuesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly issues: IssuesService,
    private readonly reports: ReportsService,
    private readonly quota: QuotaService,
  ) {}

  // ===== chapter_check 入口 =====================================================

  @Post("chapters/:id/check")
  async runChapterCheck(
    @Req() req: Request,
    @Param("id") chapterId: string,
  ): Promise<RunChapterCheckResponse> {
    const { userId } = getTenant(req);
    return enqueueChapterCheck(this.prisma, { userId, chapterId }, this.quota);
  }

  // ===== analyze_full 入口 ======================================================

  @Post("works/:workId/analyze")
  async runAnalyzeFull(
    @Req() req: Request,
    @Param("workId") workId: string,
  ): Promise<RunAnalyzeResponse> {
    const { userId } = getTenant(req);
    return enqueueAnalyzeFull(this.prisma, { userId, workId }, this.quota);
  }

  // ===== Issue list / 操作 =====================================================

  @Get("works/:workId/issues")
  async listIssues(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Query("level") level?: IssueLevel,
    @Query("scope") scope?: IssueScope,
    @Query("resolved") resolved?: string,
    @Query("chapterId") chapterId?: string,
    @Query("scopeId") scopeId?: string,
  ): Promise<ConsistencyIssueDTO[]> {
    const { userId } = getTenant(req);
    return this.issues.listByWork(userId, workId, {
      level,
      scope,
      resolved:
        resolved === undefined ? undefined : resolved === "true",
      chapterId,
      scopeId,
    });
  }

  @Patch("issues/:id")
  async updateIssue(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: UpdateIssueInput,
  ) {
    const { userId } = getTenant(req);
    return this.issues.update(userId, id, body);
  }

  // ===== Report 列表 ===========================================================

  @Get("works/:workId/reports/latest")
  async latestReport(
    @Req() req: Request,
    @Param("workId") workId: string,
  ) {
    const { userId } = getTenant(req);
    return this.reports.latest(userId, workId);
  }

  @Get("works/:workId/reports/:id")
  async reportDetail(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Param("id") id: string,
  ) {
    void workId; // 校验由 reports.service 内部 owner check 完成
    const { userId } = getTenant(req);
    return this.reports.detail(userId, id);
  }
}
