import { Module } from "@nestjs/common";
import { WorkStatsController } from "./work-stats.controller";
import { WorkStatsService } from "./work-stats.service";

@Module({
  controllers: [WorkStatsController],
  providers: [WorkStatsService],
})
export class WorkStatsModule {}
