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
import { MaterialsService } from "./materials.service";
import type {
  CreateMaterialInput,
  MaterialItemDTO,
  MaterialKind,
  MaterialListResponse,
  UpdateMaterialInput,
} from "@ai-novel/shared";

@Controller()
export class MaterialsController {
  constructor(private readonly svc: MaterialsService) {}

  @Get("materials")
  list(
    @Req() req: Request,
    @Query("kind") kind: MaterialKind | undefined,
    @Query("workId") workId: string | undefined,
    @Query("pinnedOnly") pinnedOnly: string | undefined,
    @Query("q") q: string | undefined,
    @Query("cursor") cursor: string | undefined,
    @Query("limit") limit: string | undefined,
  ): Promise<MaterialListResponse> {
    const { userId } = getTenant(req);
    return this.svc.list(userId, {
      kind,
      workId: workId as string | "global" | undefined,
      pinnedOnly: pinnedOnly === "true" || pinnedOnly === "1",
      q,
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post("materials")
  create(
    @Req() req: Request,
    @Body() body: CreateMaterialInput,
  ): Promise<MaterialItemDTO> {
    return this.svc.create(getTenant(req).userId, body);
  }

  @Patch("materials/:id")
  update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: UpdateMaterialInput,
  ): Promise<MaterialItemDTO> {
    return this.svc.update(getTenant(req).userId, id, body);
  }

  @Delete("materials/:id")
  async remove(
    @Req() req: Request,
    @Param("id") id: string,
  ): Promise<{ ok: true }> {
    await this.svc.remove(getTenant(req).userId, id);
    return { ok: true };
  }
}
