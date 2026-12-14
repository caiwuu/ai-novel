import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { VolumesService } from "./volumes.service";
import { CreateVolumeDto, UpdateVolumeDto } from "./dto";
import { getTenant } from "../../common/tenant-context";

@Controller()
export class VolumesController {
  constructor(private readonly volumes: VolumesService) {}

  @Get("works/:workId/volumes")
  async list(@Req() req: Request, @Param("workId") workId: string) {
    const { userId } = getTenant(req);
    return this.volumes.listByWork(userId, workId);
  }

  @Post("works/:workId/volumes")
  async create(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body() dto: CreateVolumeDto,
  ) {
    const { userId } = getTenant(req);
    return this.volumes.create(userId, workId, dto);
  }

  @Patch("volumes/:id")
  async update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateVolumeDto,
  ) {
    const { userId } = getTenant(req);
    return this.volumes.update(userId, id, dto);
  }

  @Delete("volumes/:id")
  async remove(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.volumes.remove(userId, id);
  }

  @Post("volumes/:id/restore")
  async restore(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.volumes.restore(userId, id);
  }
}
