import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { WorldEntriesService } from "./world-entries.service";
import { CreateWorldEntryDto, UpdateWorldEntryDto } from "./dto";

@Controller()
export class WorldEntriesController {
  constructor(private readonly service: WorldEntriesService) {}

  @Get("works/:workId/world-entries")
  list(@Req() req: Request, @Param("workId") workId: string) {
    return this.service.list(getTenant(req).userId, workId);
  }

  @Post("works/:workId/world-entries")
  create(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body() dto: CreateWorldEntryDto,
  ) {
    return this.service.create(getTenant(req).userId, workId, dto);
  }

  @Patch("world-entries/:id")
  update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateWorldEntryDto,
  ) {
    return this.service.update(getTenant(req).userId, id, dto);
  }

  @Delete("world-entries/:id")
  @HttpCode(204)
  async remove(@Req() req: Request, @Param("id") id: string) {
    await this.service.remove(getTenant(req).userId, id);
  }
}
