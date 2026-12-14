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
import { ForeshadowsService } from "./foreshadows.service";
import { CreateForeshadowDto, UpdateForeshadowDto } from "./dto";

@Controller()
export class ForeshadowsController {
  constructor(private readonly service: ForeshadowsService) {}

  @Get("works/:workId/foreshadows")
  list(@Req() req: Request, @Param("workId") workId: string) {
    return this.service.list(getTenant(req).userId, workId);
  }

  @Post("works/:workId/foreshadows")
  create(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body() dto: CreateForeshadowDto,
  ) {
    return this.service.create(getTenant(req).userId, workId, dto);
  }

  @Patch("foreshadows/:id")
  update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateForeshadowDto,
  ) {
    return this.service.update(getTenant(req).userId, id, dto);
  }

  @Delete("foreshadows/:id")
  @HttpCode(204)
  async remove(@Req() req: Request, @Param("id") id: string) {
    await this.service.remove(getTenant(req).userId, id);
  }
}
