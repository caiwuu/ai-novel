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
import { InspirationsService } from "./inspirations.service";
import type {
  CreateInspirationInput,
  InspirationItemDTO,
  InspirationKind,
  InspirationListResponse,
  UpdateInspirationInput,
} from "@ai-novel/shared";

@Controller()
export class InspirationsController {
  constructor(private readonly svc: InspirationsService) {}

  @Get("inspirations")
  list(
    @Req() req: Request,
    @Query("kind") kind: InspirationKind | undefined,
    @Query("workId") workId: string | undefined,
    @Query("pinnedOnly") pinnedOnly: string | undefined,
    @Query("status") status: string | undefined,
    @Query("q") q: string | undefined,
    @Query("cursor") cursor: string | undefined,
    @Query("limit") limit: string | undefined,
  ): Promise<InspirationListResponse> {
    const { userId } = getTenant(req);
    return this.svc.list(userId, {
      kind,
      workId: workId as string | "global" | undefined,
      pinnedOnly: pinnedOnly === "true" || pinnedOnly === "1",
      status:
        status === "unused" || status === "used" || status === "archived"
          ? status
          : undefined,
      q,
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  /** C.1 标记已用（插入正文后调用） */
  @Post("inspirations/:id/mark-used")
  markUsed(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: { chapterId: string },
  ): Promise<InspirationItemDTO> {
    return this.svc.markUsed(getTenant(req).userId, id, body?.chapterId ?? "");
  }

  @Post("inspirations")
  create(
    @Req() req: Request,
    @Body() body: CreateInspirationInput,
  ): Promise<InspirationItemDTO> {
    return this.svc.create(getTenant(req).userId, body);
  }

  @Patch("inspirations/:id")
  update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: UpdateInspirationInput,
  ): Promise<InspirationItemDTO> {
    return this.svc.update(getTenant(req).userId, id, body);
  }

  @Delete("inspirations/:id")
  async remove(
    @Req() req: Request,
    @Param("id") id: string,
  ): Promise<{ ok: true }> {
    await this.svc.remove(getTenant(req).userId, id);
    return { ok: true };
  }
}
