import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { CrossWorldService } from "./cross-world.service";
import type {
  ApplyWorldTemplateInput,
  ApplyWorldTemplateResponse,
  CreateWorldTemplateInput,
  CrossWorkWorldEntryItem,
  CursorPage,
  UpdateWorldTemplateInput,
  WorldCategory,
  WorldTemplateDTO,
} from "@ai-novel/shared";

@Controller()
export class CrossWorldController {
  constructor(private readonly svc: CrossWorldService) {}

  /** 跨作品 WorldEntry 列表 */
  @Get("users/me/world-entries")
  list(
    @Req() req: Request,
    @Query("workId") workId: string | undefined,
    @Query("category") category: WorldCategory | undefined,
    @Query("flag") flag: "pinned" | "forbidden" | undefined,
    @Query("q") q: string | undefined,
    @Query("cursor") cursor: string | undefined,
    @Query("limit") limit: string | undefined,
  ): Promise<CursorPage<CrossWorkWorldEntryItem>> {
    const { userId } = getTenant(req);
    return this.svc.listEntries(userId, {
      workId,
      category,
      flag,
      q,
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  /** WorldTemplate CRUD */
  @Get("world-templates")
  listTemplates(@Req() req: Request): Promise<WorldTemplateDTO[]> {
    return this.svc.listTemplates(getTenant(req).userId);
  }

  @Post("world-templates")
  createTemplate(
    @Req() req: Request,
    @Body() body: CreateWorldTemplateInput,
  ): Promise<WorldTemplateDTO> {
    return this.svc.createTemplate(getTenant(req).userId, body);
  }

  @Patch("world-templates/:id")
  updateTemplate(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: UpdateWorldTemplateInput,
  ): Promise<WorldTemplateDTO> {
    return this.svc.updateTemplate(getTenant(req).userId, id, body);
  }

  @Delete("world-templates/:id")
  async removeTemplate(
    @Req() req: Request,
    @Param("id") id: string,
  ): Promise<{ ok: true }> {
    await this.svc.removeTemplate(getTenant(req).userId, id);
    return { ok: true };
  }

  @Post("world-templates/:id/apply")
  applyTemplate(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: ApplyWorldTemplateInput,
  ): Promise<ApplyWorldTemplateResponse> {
    return this.svc.applyTemplate(getTenant(req).userId, id, body);
  }
}
