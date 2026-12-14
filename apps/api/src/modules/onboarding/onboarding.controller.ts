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
import { OnboardingService } from "./onboarding.service";
import { CommitOnboardingDto, UpdateOnboardingDto } from "./dto";

@Controller("onboarding")
export class OnboardingController {
  constructor(private readonly service: OnboardingService) {}

  @Post()
  create(@Req() req: Request) {
    return this.service.create(getTenant(req).userId);
  }

  @Get(":id")
  findOne(@Req() req: Request, @Param("id") id: string) {
    return this.service.findOne(getTenant(req).userId, id);
  }

  @Patch(":id")
  update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateOnboardingDto,
  ) {
    return this.service.update(getTenant(req).userId, id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(@Req() req: Request, @Param("id") id: string) {
    await this.service.remove(getTenant(req).userId, id);
  }

  @Post(":id/commit")
  commit(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: CommitOnboardingDto,
  ) {
    return this.service.commit(getTenant(req).userId, id, dto);
  }

  // ----- AI 生成（M2） -----

  @Post(":id/generate")
  generate(@Req() req: Request, @Param("id") id: string) {
    return this.service.startGenerate(getTenant(req).userId, id);
  }

  @Post(":id/regenerate-titles")
  regenerateTitles(@Req() req: Request, @Param("id") id: string) {
    return this.service.regenerateTitles(getTenant(req).userId, id);
  }

  @Get(":id/generation")
  generationStatus(@Req() req: Request, @Param("id") id: string) {
    return this.service.getGenerationStatus(getTenant(req).userId, id);
  }
}
