import { Controller, Get, Req } from "@nestjs/common";
import type { Request } from "express";
import { WorksService } from "./works.service";
import { getTenant } from "../../common/tenant-context";
import type { TrashedWorkDTO } from "@ai-novel/shared";

/**
 * 与 `GET /trash/chapters` 对称的作品回收站。
 * 单独一个无前缀 controller 是因为 WorksController 挂在 `works` 前缀下，
 * 放进去只能得到 `/works/trash` —— 那样两种回收资源的路径形状就不一致了。
 */
@Controller()
export class WorksTrashController {
  constructor(private readonly works: WorksService) {}

  @Get("trash/works")
  async listTrashedWorks(@Req() req: Request): Promise<TrashedWorkDTO[]> {
    const { userId } = getTenant(req);
    return this.works.listTrashed(userId);
  }
}
