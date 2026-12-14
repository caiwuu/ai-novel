import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { PrismaService } from "../../prisma/prisma.service";
import { getTenant } from "../../common/tenant-context";
import { ContextBuilderService } from "./context-builder.service";
import { enqueueEditorTask } from "./enqueue-editor-task";
import { enqueueChapterTask } from "./enqueue-chapter-task";
import { QuotaService } from "../quota/quota.service";
import {
  ERROR_CODES,
  type CreateEditorAITaskInput,
  type CreateEditorAITaskResponse,
  type WriteContextDTO,
} from "@ai-novel/shared";

@Controller()
export class EditorTasksController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contextBuilder: ContextBuilderService,
    private readonly quota: QuotaService,
  ) {}

  /**
   * §17.7 GET /chapters/:id/context — 给 RightPanel 上下文 Tab 用，
   * 也可在前端 dry-run prompt 预览。
   */
  @Get("chapters/:id/context")
  async getContext(
    @Req() req: Request,
    @Param("id") chapterId: string,
    @Query("cursor") cursor: string | undefined,
  ): Promise<WriteContextDTO> {
    const { userId } = getTenant(req);
    return this.contextBuilder.build(userId, chapterId, {
      cursorOffset: cursor ? Number(cursor) : undefined,
    });
  }

  /**
   * §17.7 POST /works/:workId/ai-tasks — 编辑器内段落级任务统一入口。
   * 同步：①补缺失 summary（D17 inline 兜底，立刻 enqueue 不阻塞）→
   *      ②建 task + enqueue → 返回 taskId
   * 客户端拿到 taskId 后用 GET /ai-tasks/:taskId/stream 接流。
   */
  @Post("works/:workId/ai-tasks")
  async createEditorTask(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body() body: CreateEditorAITaskInput,
  ): Promise<CreateEditorAITaskResponse> {
    const { userId } = getTenant(req);

    // 校验 work 归属
    const work = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!work) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.WORK_NOT_FOUND, message: `Work ${workId} not found` },
      });
    }

    // ① inline summary 兜底：缺失就静默入队（不等待）
    try {
      const missing = await this.contextBuilder.findMissingSummaries(
        userId,
        body.chapterId,
      );
      for (const cid of missing) {
        await enqueueChapterTask(this.prisma, {
          userId,
          chapterId: cid,
          type: "chapter_summary",
        });
      }
    } catch {
      // 兜底入队失败不应阻塞主任务
    }

    // ② 段落级任务
    try {
      const { taskId } = await enqueueEditorTask(
        this.prisma,
        {
          userId,
          workId,
          type: body.type,
          chapterId: body.chapterId,
          cursorOffset: body.cursorOffset,
          selection: body.selection,
          length: body.length,
          hint: body.hint,
        },
        this.quota,
      );
      return { taskId };
    } catch (e) {
      // QuotaService 抛 ForbiddenException 已是结构化业务错；非 string message 直接抛
      if (e instanceof BadRequestException || e instanceof NotFoundException) {
        throw e;
      }
      const msg = (e as Error).message;
      // 把所有 ERROR_CODES.* 前缀的业务错误映射成 4xx
      const mapped = mapEditorTaskError(msg);
      if (mapped) throw mapped;
      throw e;
    }
  }
}

function mapEditorTaskError(msg: string): BadRequestException | NotFoundException | null {
  const codes = [
    ERROR_CODES.AI_TASK_INVALID_INPUT,
    ERROR_CODES.AI_SELECTION_REQUIRED,
    ERROR_CODES.AI_SELECTION_TOO_LONG,
    ERROR_CODES.AI_HINT_REQUIRED,
  ] as const;
  for (const code of codes) {
    if (msg.startsWith(code)) {
      return new BadRequestException({ error: { code, message: msg } });
    }
  }
  if (msg.startsWith(ERROR_CODES.CHAPTER_NOT_FOUND)) {
    return new NotFoundException({
      error: { code: ERROR_CODES.CHAPTER_NOT_FOUND, message: msg },
    });
  }
  return null;
}
