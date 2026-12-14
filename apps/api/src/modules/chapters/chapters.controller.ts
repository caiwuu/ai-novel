import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { ChaptersService } from "./chapters.service";
import { RevisionsService } from "./revisions.service";
import { ScenesService } from "./scenes.service";
import {
  CreateChapterDto,
  CreateChapterRevisionDto,
  UpdateChapterDto,
  UpdateSceneDto,
  MoveSceneDto,
} from "./dto";
import { getTenant } from "../../common/tenant-context";

@Controller()
export class ChaptersController {
  constructor(
    private readonly chapters: ChaptersService,
    private readonly revisions: RevisionsService,
    private readonly scenes: ScenesService,
  ) {}

  @Get("works/:workId/chapters")
  async list(@Req() req: Request, @Param("workId") workId: string) {
    const { userId } = getTenant(req);
    return this.chapters.listByWork(userId, workId);
  }

  @Post("works/:workId/chapters")
  async create(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body() dto: CreateChapterDto,
  ) {
    const { userId } = getTenant(req);
    return this.chapters.create(userId, workId, dto);
  }

  @Get("chapters/:id")
  async detail(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.chapters.getDetail(userId, id);
  }

  @Patch("chapters/:id")
  async update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateChapterDto,
  ) {
    const { userId } = getTenant(req);
    return this.chapters.update(userId, id, dto);
  }

  @Delete("chapters/:id")
  async remove(
    @Req() req: Request,
    @Param("id") id: string,
    @Query("hard") hard?: string,
  ) {
    const { userId } = getTenant(req);
    if (hard === "true" || hard === "1") {
      return this.chapters.hardRemove(userId, id);
    }
    return this.chapters.remove(userId, id);
  }

  @Post("chapters/:id/restore")
  async restore(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.chapters.restore(userId, id);
  }

  // ---- 场景 --------------------------------------------------------------

  @Get("chapters/:id/scenes")
  async listScenes(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.scenes.listByChapter(userId, id);
  }

  @Get("works/:workId/scenes")
  async listWorkScenes(@Req() req: Request, @Param("workId") workId: string) {
    const { userId } = getTenant(req);
    return this.scenes.listByWork(userId, workId);
  }

  @Post("scenes/:id/move")
  async moveScene(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: MoveSceneDto,
  ) {
    const { userId } = getTenant(req);
    return this.scenes.move(userId, id, {
      targetChapterId: dto.targetChapterId,
      targetIndex: dto.targetIndex,
    });
  }

  @Patch("scenes/:id")
  async updateScene(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateSceneDto,
  ) {
    const { userId } = getTenant(req);
    return this.scenes.update(userId, id, dto);
  }

  // ---- 版本快照 ----------------------------------------------------------

  @Get("chapters/:id/revisions")
  async listRevisions(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.revisions.list(userId, id);
  }

  @Post("chapters/:id/revisions")
  async createRevision(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: CreateChapterRevisionDto,
  ) {
    const { userId } = getTenant(req);
    return this.revisions.create(userId, id, {
      reason: dto.reason,
      note: dto.note,
    });
  }

  @Get("revisions/:id")
  async revisionDetail(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.revisions.detail(userId, id);
  }

  @Post("revisions/:id/restore")
  async restoreRevision(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    const r = await this.revisions.restore(userId, id);
    return {
      chapter: await this.chapters.getDetail(userId, r.chapterId),
      backupRevisionId: r.backupRevisionId,
    };
  }

  @Delete("revisions/:id")
  async removeRevision(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.revisions.remove(userId, id);
  }

  /** C1.4 章节排序：同卷内上移/下移一位 */
  @Post("chapters/:id/move")
  async move(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: { direction: "up" | "down" },
  ) {
    const { userId } = getTenant(req);
    const direction = body?.direction === "down" ? "down" : "up";
    return this.chapters.move(userId, id, direction);
  }

  @Get("trash/chapters")
  async listTrashed(@Req() req: Request) {
    const { userId } = getTenant(req);
    return this.chapters.listTrashed(userId);
  }

  // ========== M3 §17.7 ==========

  /** A.1.3「生成本章梗概」：强制入队 chapter_summary（与 60s 防抖同一任务，去重复用） */
  @Post("chapters/:id/summarize")
  async summarize(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.chapters.generateSummary(userId, id);
  }

  /** A.1.3「提取本章伏笔」 */
  @Post("chapters/:id/extract-hooks")
  async extractHooks(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.chapters.extractHooks(userId, id);
  }

  /** AI 建议分场 */
  @Post("chapters/:id/suggest-scenes")
  async suggestScenes(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.chapters.suggestScenes(userId, id);
  }

  @Patch("chapters/:id/summary")
  async patchSummary(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: { summary: string | null },
  ) {
    const { userId } = getTenant(req);
    return this.chapters.updateSummary(userId, id, body.summary);
  }

  @Patch("chapters/:id/digest")
  async patchDigest(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: { digest: string | null },
  ) {
    const { userId } = getTenant(req);
    return this.chapters.updateDigest(userId, id, body.digest);
  }

  @Post("chapters/:id/digest")
  async generateDigest(@Req() req: Request, @Param("id") id: string) {
    const { userId } = getTenant(req);
    return this.chapters.generateDigest(userId, id);
  }
}
