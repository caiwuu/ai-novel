import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { WorksService } from "./works.service";
import { CreateWorkDto, ListWorksQueryDto, UpdateWorkDto } from "./dto";
import { getTenant } from "../../common/tenant-context";
import { ERROR_CODES } from "@ai-novel/shared";

@Controller("works")
export class WorksController {
  constructor(private readonly works: WorksService) {}

  @Get()
  async list(@Req() req: Request, @Query() query: ListWorksQueryDto) {
    const { userId } = getTenant(req);
    return this.works.list(userId, query);
  }

  @Post()
  async create(@Req() req: Request, @Body() dto: CreateWorkDto) {
    const { userId } = getTenant(req);
    return this.works.create(userId, dto);
  }

  @Patch(":id")
  async update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateWorkDto,
  ) {
    const { userId } = getTenant(req);
    return this.works.update(userId, id, dto);
  }

  /** 软删作品（deletedAt 置位）；列表 / 详情 / 搜索均已按 deletedAt 过滤 */
  @Delete(":id")
  async remove(
    @Req() req: Request,
    @Param("id") id: string,
    @Query("hard") hard?: string,
  ) {
    const { userId } = getTenant(req);
    // ?hard=true：永久删除，仅限已在回收站的作品
    if (hard === "true" || hard === "1") return this.works.hardRemove(userId, id);
    return this.works.softRemove(userId, id);
  }

  /** 从回收站恢复作品。注册在 `@Get(":id")` 之前，避免被它吃掉。 */
  @Post(":id/restore")
  async restore(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.works.restore(userId, id);
  }

  @Get(":id")
  async detail(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    const work = await this.works.findOne(userId, id);
    if (!work) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.WORK_NOT_FOUND,
          message: `Work ${id} not found`,
        },
      });
    }
    const words = await this.works.wordsOf(id);
    return {
      ...this.works.toSummary(work, words),
      genre: work.genre,
      style: work.style,
      core: {
        desire: work.coreDesire,
        obstacle: work.coreObstacle,
        flaw: work.coreFlaw,
        conflict: work.coreConflict,
        cost: work.coreCost,
      },
    };
  }
}
