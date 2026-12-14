import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { CharactersService } from "./characters.service";
import { CreateCharacterDto, UpdateCharacterDto } from "./dto";

@Controller()
export class CharactersController {
  constructor(private readonly service: CharactersService) {}

  @Get("works/:workId/characters")
  list(@Req() req: Request, @Param("workId") workId: string) {
    return this.service.list(getTenant(req).userId, workId);
  }

  @Post("works/:workId/characters")
  create(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body() dto: CreateCharacterDto,
  ) {
    return this.service.create(getTenant(req).userId, workId, dto);
  }

  /** C5.4 出场记录（按章节顺序） */
  @Get("characters/:id/appearances")
  appearances(@Req() req: Request, @Param("id") id: string) {
    return this.service.appearances(getTenant(req).userId, id);
  }

  // ===== C4.3-C4.5 人物关系 =====

  @Get("works/:workId/relations")
  listRelations(@Req() req: Request, @Param("workId") workId: string) {
    return this.service.listRelations(getTenant(req).userId, workId);
  }

  @Post("works/:workId/relations")
  createRelation(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body()
    body: { fromId: string; toId: string; type: string; visible?: boolean; note?: string },
  ) {
    return this.service.createRelation(getTenant(req).userId, workId, body);
  }

  @Patch("relations/:id")
  updateRelation(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: { type?: unknown; visible?: unknown; note?: unknown; reverse?: unknown },
  ) {
    return this.service.updateRelation(getTenant(req).userId, id, body ?? {});
  }

  @Put("works/:workId/relation-layout")
  saveRelationLayout(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body() body: { positions?: unknown; reset?: unknown },
  ) {
    return this.service.saveRelationLayout(getTenant(req).userId, workId, body ?? {});
  }

  @Delete("relations/:id")
  @HttpCode(204)
  async removeRelation(@Req() req: Request, @Param("id") id: string) {
    await this.service.removeRelation(getTenant(req).userId, id);
  }

  @Patch("characters/:id")
  update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateCharacterDto,
  ) {
    return this.service.update(getTenant(req).userId, id, dto);
  }

  @Delete("characters/:id")
  @HttpCode(204)
  async remove(@Req() req: Request, @Param("id") id: string) {
    await this.service.remove(getTenant(req).userId, id);
  }
}
