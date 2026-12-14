import { Body, Controller, Get, Patch, Req } from "@nestjs/common";
import type { Request } from "express";
import type { UserSettingsDTO } from "@ai-novel/shared";
import { SettingsService } from "./settings.service";
import { UpdateUserSettingsDto } from "./dto";
import { getTenant } from "../../common/tenant-context";

@Controller("settings")
export class SettingsController {
  constructor(private readonly svc: SettingsService) {}

  @Get()
  async get(@Req() req: Request): Promise<UserSettingsDTO> {
    const { userId } = getTenant(req);
    return this.svc.get(userId);
  }

  @Patch()
  async update(
    @Req() req: Request,
    @Body() body: UpdateUserSettingsDto,
  ): Promise<UserSettingsDTO> {
    const { userId } = getTenant(req);
    return this.svc.update(userId, body);
  }
}
