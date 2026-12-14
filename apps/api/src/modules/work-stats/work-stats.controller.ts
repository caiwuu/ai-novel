import { Controller, Get, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { WorkStatsService } from "./work-stats.service";
import type {
  WorkStatsAiBreakdown,
  WorkStatsByWorkItem,
  WorkStatsHeatmap,
  WorkStatsOverview,
  WorkStatsTimeseries,
} from "@ai-novel/shared";

@Controller("users/me/stats")
export class WorkStatsController {
  constructor(private readonly stats: WorkStatsService) {}

  @Get("overview")
  overview(@Req() req: Request): Promise<WorkStatsOverview> {
    return this.stats.overview(getTenant(req).userId);
  }

  @Get("timeseries")
  timeseries(
    @Req() req: Request,
    @Query("metric") metric: "words" | "cost" | "aiCalls" | "minutes" = "words",
    @Query("period") period: "day" | "week" | "month" = "day",
    @Query("since") since: string | undefined,
    @Query("until") until: string | undefined,
  ): Promise<WorkStatsTimeseries> {
    return this.stats.timeseries(getTenant(req).userId, {
      metric,
      period,
      since,
      until,
    });
  }

  @Get("heatmap")
  heatmap(
    @Req() req: Request,
    @Query("weeks") weeks: string | undefined,
  ): Promise<WorkStatsHeatmap> {
    return this.stats.heatmap(
      getTenant(req).userId,
      weeks ? Math.min(Math.max(Number(weeks), 1), 52) : 12,
    );
  }

  @Get("by-work")
  byWork(@Req() req: Request): Promise<WorkStatsByWorkItem[]> {
    return this.stats.byWork(getTenant(req).userId);
  }

  @Get("ai-breakdown")
  aiBreakdown(
    @Req() req: Request,
    @Query("since") since: string | undefined,
    @Query("until") until: string | undefined,
  ): Promise<WorkStatsAiBreakdown> {
    return this.stats.aiBreakdown(getTenant(req).userId, { since, until });
  }
}
