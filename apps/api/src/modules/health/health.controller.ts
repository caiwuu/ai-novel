import { Controller, Get } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../../prisma/prisma.service";
import { Public } from "../../common/tenant.guard";

@Controller("health")
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Get()
  async check() {
    const dbOk = await this.prisma.ping();
    return {
      ok: dbOk,
      service: "ai-novel-api",
      mode: this.config.get<string>("APP_MODE", "single"),
      timestamp: new Date().toISOString(),
      db: dbOk ? "up" : "down",
    };
  }
}
