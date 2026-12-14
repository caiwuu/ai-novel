import { Controller, Get, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { SearchService } from "./search.service";
import type { GlobalSearchResponse } from "@ai-novel/shared";

@Controller()
export class SearchController {
  constructor(private readonly svc: SearchService) {}

  /** M7.5 ⌘K 全局搜索：GET /search?q= */
  @Get("search")
  search(
    @Req() req: Request,
    @Query("q") q: string | undefined,
  ): Promise<GlobalSearchResponse> {
    return this.svc.search(getTenant(req).userId, q ?? "");
  }
}
