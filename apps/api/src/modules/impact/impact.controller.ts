import { Body, Controller, Get, Param, Patch, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import type { ImpactRunDetail, ImpactRunSummary, ImportManuscriptResult } from "@ai-novel/shared";
import { getTenant } from "../../common/tenant-context";
import { CreateImpactDto, ImportManuscriptDto, UpdateImpactFeedbackDto } from "./dto";
import { ImpactService } from "./impact.service";

@Controller()
export class ImpactController {
  constructor(private readonly impact: ImpactService) {}

  @Post("works/import-manuscript")
  importManuscript(@Req() req: Request, @Body() dto: ImportManuscriptDto): Promise<ImportManuscriptResult> {
    return this.impact.importManuscript(getTenant(req).userId, dto);
  }

  @Post("works/:workId/impact")
  create(@Req() req: Request, @Param("workId") workId: string, @Body() dto: CreateImpactDto): Promise<{ id: string }> {
    return this.impact.create(getTenant(req).userId, workId, dto);
  }

  @Get("works/:workId/impact")
  list(@Req() req: Request, @Param("workId") workId: string): Promise<ImpactRunSummary[]> {
    return this.impact.list(getTenant(req).userId, workId);
  }

  @Get("impact/:id")
  detail(@Req() req: Request, @Param("id") id: string): Promise<ImpactRunDetail> {
    return this.impact.detail(getTenant(req).userId, id);
  }

  @Patch("impact/:id/feedback")
  feedback(@Req() req: Request, @Param("id") id: string, @Body() dto: UpdateImpactFeedbackDto): Promise<ImpactRunDetail> {
    return this.impact.feedback(getTenant(req).userId, id, dto);
  }

  /** 选“改的是哪几段”用；切段口径与分析时一致 */
  @Get("chapters/:id/paragraphs")
  paragraphs(@Req() req: Request, @Param("id") id: string): Promise<{ paragraphs: string[] }> {
    return this.impact.paragraphs(getTenant(req).userId, id);
  }
}
