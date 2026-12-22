import { createHash } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { UsageService } from "../usage/usage.service";
import { getWordCountMode } from "../../common/word-count-mode";
import { newId } from "../../common/ulid";
import {
  countWords,
  pmToPlainText,
  validateProseMirrorDoc,
} from "../../common/prosemirror";
import {
  ERROR_CODES,
  type ChapterDetail,
  type ChapterFlag,
  type ChapterStatus,
  type ChapterSummary,
  type ProseMirrorDoc,
  type SummaryState,
} from "@ai-novel/shared";
import type { CreateChapterDto, UpdateChapterDto } from "./dto";
import { enqueueChapterTask } from "../ai-tasks/enqueue-chapter-task";
import { refreshChapterLinks } from "./chapter-links";
import { syncScenes } from "./scene-sync";

@Injectable()
export class ChaptersService {
  private readonly logger = new Logger(ChaptersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly usage: UsageService,
  ) {}

  /**
   * 列出某作品下所有未删章节，按 (volumeId.order, chapter.order) 升序。
   * 数据量预期 < 几百条，一次性返回足够。
   */
  async listByWork(userId: string, workId: string): Promise<{
    volumes: Array<{ id: string; title: string; order: number; targetChapters: number | null }>;
    chapters: ChapterSummary[];
  }> {
    await this.assertWork(userId, workId);

    const [volumes, chapters] = await Promise.all([
      this.prisma.volume.findMany({
        where: { workId, deletedAt: null },
        orderBy: { order: "asc" },
        select: { id: true, title: true, order: true, targetChapters: true },
      }),
      this.prisma.chapter.findMany({
        where: { workId, deletedAt: null },
        orderBy: [{ volume: { order: "asc" } }, { order: "asc" }],
      }),
    ]);

    return {
      volumes,
      chapters: chapters.map((c) => this.toSummary(c)),
    };
  }

  async getDetail(userId: string, id: string): Promise<ChapterDetail> {
    const chapter = await this.prisma.chapter.findFirst({
      where: { id, deletedAt: null, work: { deletedAt: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!chapter) throw this.notFound(id);
    if (chapter.work.userId !== userId) throw this.forbidden();

    return {
      ...this.toSummary(chapter),
      contentJson: (chapter.contentJson as ProseMirrorDoc | null) ?? null,
      plainText: chapter.plainText ?? null,
      conflictScore: chapter.conflictScore ?? null,
      excitementCount: chapter.excitementCount ?? null,
      pacingLabel: chapter.pacingLabel ?? null,
      digest: chapter.digest ?? null,
      digestVersion: chapter.digestVersion ?? 0,
      contentHash: chapter.contentHash ?? null,
      summaryState: this.summaryStateOf(chapter),
    };
  }

  /** 摘要新鲜度（标题栏状态按钮的数据源） */
  private summaryStateOf(c: {
    summary: string | null;
    summaryEditedAt: Date | null;
    summaryHash: string | null;
    contentHash: string | null;
  }): SummaryState {
    if (!c.summary) return "none";
    if (c.summaryEditedAt) return "manual";
    // contentHash 为空 = 正文从未经编辑器保存（seed 数据），基线即视为同步
    if (!c.contentHash) return "fresh";
    return c.summaryHash === c.contentHash ? "fresh" : "stale";
  }

  async create(
    userId: string,
    workId: string,
    dto: CreateChapterDto,
  ): Promise<ChapterSummary> {
    await this.assertWork(userId, workId);

    return this.prisma.$transaction(async (tx) => {
      // 0) 锁 Work 行串行化同作品建章：
      //    READ COMMITTED 下两个并发事务会读到相同 maxNumber → number 重复
      //   （实测 10 并发重复 8 个）。FOR UPDATE 让后来的事务等前一个提交。
      await tx.$queryRaw`SELECT id FROM "Work" WHERE id = ${workId} FOR UPDATE`;

      // 1) 选卷：dto.volumeId 优先，否则用 order=1 的卷；都没有则现建一卷
      // 已软删的卷不参与
      let volume = dto.volumeId
        ? await tx.volume.findFirst({
            where: { id: dto.volumeId, workId, deletedAt: null },
          })
        : await tx.volume.findFirst({
            where: { workId, deletedAt: null },
            orderBy: { order: "asc" },
          });
      if (!volume) {
        volume = await tx.volume.create({
          data: {
            id: newId("v"),
            workId,
            title: "卷一",
            order: 1,
          },
        });
      }

      // 2) 计算插入位置 (order) + 全书 number
      let nextOrder: number;
      if (dto.insertAfter) {
        const ref = await tx.chapter.findFirst({
          where: { id: dto.insertAfter, volumeId: volume.id },
        });
        if (!ref) throw this.notFound(dto.insertAfter);
        // 把 ref 之后的章节 order +1，给新章节腾位
        await tx.chapter.updateMany({
          where: { volumeId: volume.id, order: { gt: ref.order }, deletedAt: null },
          data: { order: { increment: 1 } },
        });
        nextOrder = ref.order + 1;
      } else {
        const last = await tx.chapter.findFirst({
          where: { volumeId: volume.id, deletedAt: null },
          orderBy: { order: "desc" },
        });
        nextOrder = (last?.order ?? 0) + 1;
      }

      // 全书 number 始终递增（排除已软删章节，避免删章后新建跳号）
      const maxNumber = await tx.chapter.aggregate({
        where: { workId, deletedAt: null },
        _max: { number: true },
      });
      const number = (maxNumber._max.number ?? 0) + 1;

      const created = await tx.chapter.create({
        data: {
          id: newId("c"),
          workId,
          volumeId: volume.id,
          order: nextOrder,
          number,
          title: dto.title?.trim() || `第${number}章`,
          status: "draft",
          flags: [],
          goal: dto.goal ?? null,
          wordCount: 0,
        },
      });

      return this.toSummary(created);
    });
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateChapterDto,
  ): Promise<ChapterSummary> {
    const existing = await this.prisma.chapter.findFirst({
      where: { id, deletedAt: null, work: { deletedAt: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!existing) throw this.notFound(id);
    if (existing.work.userId !== userId) throw this.forbidden();

    if (existing.version !== dto.version) {
      throw new ConflictException({
        error: {
          code: ERROR_CODES.CHAPTER_VERSION_CONFLICT,
          message: "Chapter has been updated elsewhere",
          details: { current: existing.version, sent: dto.version },
        },
      });
    }

    // ----- 收集需要更新的字段 -----
    const data: Prisma.ChapterUpdateInput = { version: { increment: 1 } };

    // trim 后为空的标题（纯空格）直接忽略，避免列表出现空白标题
    if (dto.title !== undefined && dto.title.trim().length > 0) {
      data.title = dto.title.trim();
    }
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.flags !== undefined) data.flags = { set: dto.flags };
    if (dto.goal !== undefined) data.goal = dto.goal;

    // ----- 正文 -----
    let oldWords = existing.wordCount ?? 0;
    let newWords = oldWords;
    let chapterJustFinished = false;

    let plainTextChanged = false;
    let newPlainText: string | null = null;

    if (dto.contentJson !== undefined) {
      if (dto.contentJson === null) {
        data.contentJson = Prisma.JsonNull;
        data.plainText = "";
        newWords = 0;
        newPlainText = "";
      } else {
        validateProseMirrorDoc(dto.contentJson);
        const plain = pmToPlainText(dto.contentJson as ProseMirrorDoc);
        newWords = countWords(plain, await getWordCountMode(this.prisma, userId));
        data.contentJson = dto.contentJson as unknown as Prisma.InputJsonValue;
        data.plainText = plain;
        newPlainText = plain;
      }
      data.wordCount = newWords;

      // M3 §17.3：维护 contentHash。变化才入库 / 才触发 summary 调度。
      const newHash = hashPlainText(newPlainText);
      if (newHash !== existing.contentHash) {
        data.contentHash = newHash;
        plainTextChanged = true;
      }
    }

    if (dto.summary !== undefined) {
      data.summary = dto.summary;
      data.summaryEditedAt = new Date();
    }
    if (dto.digest !== undefined) {
      data.digest = dto.digest;
      data.digestEditedAt = new Date();
    }

    if (dto.status === "done" && existing.status !== "done") {
      chapterJustFinished = true;
    }

    // ----- 落库：CAS（where 带 version）-----
    // 前面的 version 比对只是快速路径；并发下两个请求可能都通过比对（TOCTOU），
    // 真正的一致性由这里的条件更新保证：同一 version 只有一个请求能写进去。
    const cas = await this.prisma.chapter.updateMany({
      where: { id, version: dto.version, deletedAt: null },
      data,
    });
    if (cas.count === 0) {
      const cur = await this.prisma.chapter.findFirst({
        where: { id, deletedAt: null },
        select: { version: true },
      });
      if (!cur) throw this.notFound(id);
      throw new ConflictException({
        error: {
          code: ERROR_CODES.CHAPTER_VERSION_CONFLICT,
          message: "Chapter has been updated elsewhere",
          details: { current: cur.version, sent: dto.version },
        },
      });
    }
    const updated = await this.prisma.chapter.findUniqueOrThrow({
      where: { id },
    });

    // ----- UsageDaily 累加（异步同事务外，不阻塞主响应） -----
    const wordsDelta = Math.max(0, newWords - oldWords);
    const minutes = dto.activeSeconds
      ? Math.round(dto.activeSeconds / 60)
      : 0;
    if (wordsDelta || minutes || chapterJustFinished) {
      await this.usage.addDelta(userId, {
        words: wordsDelta,
        minutes,
        chaptersDone: chapterJustFinished ? 1 : 0,
      });
    }

    if (plainTextChanged) {
      // 摘要不再自动生成（改为编辑器标题栏手动触发，summaryHash 判断新鲜度）
      // 「本章相关人物 / 规则」文本匹配刷新（fire-and-forget，不阻塞保存响应）
      void refreshChapterLinks(
        this.prisma,
        existing.workId,
        id,
        newPlainText ?? "",
      ).catch(() => {});
    }

    // 场景索引跟着正文走。放在 contentJson 变化时同步（不只是 plainText 变化）：
    // 作者只插了一个分隔符、一个字没改时 plainText 不变，但场景切分变了。
    if (dto.contentJson !== undefined) {
      void syncScenes(this.prisma, {
        chapterId: id,
        workId: existing.workId,
        userId,
        doc: (dto.contentJson as ProseMirrorDoc | null) ?? null,
      }).catch((e) =>
        this.logger.warn(`syncScenes failed for ${id}: ${String(e)}`),
      );
    }

    return this.toSummary(updated);
  }

  // ============================================================================
  // §17.3 update digest / summary / 60s 防抖调度
  // ============================================================================

  /**
   * 直接覆盖 summary（用户在 RightPanel 手改用）。
   * 写入 summaryEditedAt 后，processor 写入会被让位（writeSummary 里判 startedAt < editedAt）。
   */
  async updateSummary(userId: string, id: string, summary: string | null) {
    await this.assertChapterOwner(userId, id);
    await this.prisma.chapter.update({
      where: { id },
      data: { summary, summaryEditedAt: new Date() },
    });
    return { ok: true } as const;
  }

  async updateDigest(userId: string, id: string, digest: string | null) {
    await this.assertChapterOwner(userId, id);
    await this.prisma.chapter.update({
      where: { id },
      data: { digest, digestEditedAt: new Date() },
    });
    return { ok: true } as const;
  }

  /**
   * 强制立刻调度 chapter_digest（不防抖）。
   * 对应 POST /chapters/:id/digest。
   */
  async generateDigest(userId: string, id: string) {
    await this.assertChapterOwner(userId, id);
    return enqueueChapterTask(this.prisma, {
      userId,
      chapterId: id,
      type: "chapter_digest",
    });
  }

  /** 强制立刻调度 chapter_summary（A.1.3「生成本章梗概」入口） */
  async generateSummary(userId: string, id: string) {
    await this.assertChapterOwner(userId, id);
    // 正文太短没有可摘的信息，LLM 只会硬凑幻觉——直接拒绝（前端按钮同样禁用，双保险）
    const ch = await this.prisma.chapter.findUnique({
      where: { id },
      select: { plainText: true },
    });
    if ((ch?.plainText ?? "").trim().length < 30) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: "正文不足 30 字，无需生成摘要",
        },
      });
    }
    return enqueueChapterTask(this.prisma, {
      userId,
      chapterId: id,
      type: "chapter_summary",
    });
  }

  /** A.1.3「提取本章伏笔」：扫描正文产出候选，用户勾选后入伏笔库 */
  async extractHooks(userId: string, id: string) {
    await this.assertChapterOwner(userId, id);
    // 与 generateSummary 同理，但门槛更高：ExtractHooksSchema 强制至少 1 条候选，
    // 正文太短等于逼 LLM 凭空编一个伏笔出来
    const ch = await this.prisma.chapter.findUnique({
      where: { id },
      select: { plainText: true },
    });
    if ((ch?.plainText ?? "").trim().length < 100) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: "正文不足 100 字，无法提取伏笔",
        },
      });
    }
    return enqueueChapterTask(this.prisma, {
      userId,
      chapterId: id,
      type: "extract_hooks",
    });
  }

  /** AI 建议分场：返回候选，实际插入由前端确认后在编辑器里做 */
  async suggestScenes(userId: string, id: string) {
    await this.assertChapterOwner(userId, id);
    const ch = await this.prisma.chapter.findUnique({
      where: { id },
      select: { plainText: true },
    });
    // 少于 300 字通常就是一场，让模型硬切只会切出无意义的碎片
    if ((ch?.plainText ?? "").trim().length < 300) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: "正文不足 300 字，通常只有一场，无需分场",
        },
      });
    }
    return enqueueChapterTask(this.prisma, {
      userId,
      chapterId: id,
      type: "suggest_scenes",
    });
  }

  /**
   * C1.4 章节排序：与同卷相邻章交换 order。
   * 到顶/到底时为 no-op（moved: false），前端按钮可据此禁用。
   */
  async move(
    userId: string,
    id: string,
    direction: "up" | "down",
  ): Promise<{ moved: boolean }> {
    const ch = await this.prisma.chapter.findFirst({
      where: { id, deletedAt: null, work: { deletedAt: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!ch) throw this.notFound(id);
    if (ch.work.userId !== userId) throw this.forbidden();

    return this.prisma.$transaction(async (tx) => {
      // 锁 Work 行，避免与并发建章/移动交错产生重复 order
      await tx.$queryRaw`SELECT id FROM "Work" WHERE id = ${ch.workId} FOR UPDATE`;
      const neighbor = await tx.chapter.findFirst({
        where: {
          volumeId: ch.volumeId,
          deletedAt: null,
          order: direction === "up" ? { lt: ch.order } : { gt: ch.order },
        },
        orderBy: { order: direction === "up" ? "desc" : "asc" },
        select: { id: true, order: true },
      });
      if (!neighbor) return { moved: false };
      // 交换 order（借用临时值避免撞唯一约束——order 无唯一约束，直接换）
      await tx.chapter.update({
        where: { id: ch.id },
        data: { order: neighbor.order },
      });
      await tx.chapter.update({
        where: { id: neighbor.id },
        data: { order: ch.order },
      });
      return { moved: true };
    });
  }

  private async assertChapterOwner(userId: string, id: string) {
    const ch = await this.prisma.chapter.findFirst({
      where: { id, deletedAt: null, work: { deletedAt: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!ch) throw this.notFound(id);
    if (ch.work.userId !== userId) throw this.forbidden();
  }

  async remove(userId: string, id: string): Promise<{ ok: true }> {
    const existing = await this.prisma.chapter.findFirst({
      where: { id, deletedAt: null, work: { deletedAt: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!existing) throw this.notFound(id);
    if (existing.work.userId !== userId) throw this.forbidden();

    await this.prisma.chapter.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    return { ok: true };
  }

  /** 从回收站恢复软删章节 */
  async restore(userId: string, id: string): Promise<ChapterSummary> {
    const existing = await this.prisma.chapter.findFirst({
      where: { id, deletedAt: { not: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!existing) throw this.notFound(id);
    if (existing.work.userId !== userId) throw this.forbidden();

    const restored = await this.prisma.chapter.update({
      where: { id },
      data: { deletedAt: null },
    });
    return this.toSummary(restored);
  }

  /** 永久删除：只允许已在回收站中的章节走此路径 */
  async hardRemove(userId: string, id: string): Promise<{ ok: true }> {
    const existing = await this.prisma.chapter.findFirst({
      where: { id, deletedAt: { not: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!existing) throw this.notFound(id);
    if (existing.work.userId !== userId) throw this.forbidden();

    await this.prisma.chapter.delete({ where: { id } });
    return { ok: true };
  }

  /** 列出当前用户回收站里的章节（按 deletedAt desc） */
  async listTrashed(userId: string): Promise<
    Array<
      ChapterSummary & {
        deletedAt: string;
        workTitle: string;
      }
    >
  > {
    const rows = await this.prisma.chapter.findMany({
      // work.deletedAt 过滤：被软删作品的章节不该出现在回收站（恢复了也指向幽灵作品）
      where: { deletedAt: { not: null }, work: { userId, deletedAt: null } },
      orderBy: { deletedAt: "desc" },
      include: { work: { select: { title: true } } },
    });
    return rows.map((c) => ({
      ...this.toSummary(c),
      deletedAt: (c.deletedAt as Date).toISOString(),
      workTitle: c.work.title,
    }));
  }

  // ===== helpers =====

  private async assertWork(userId: string, workId: string) {
    const work = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!work) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.WORK_NOT_FOUND, message: `Work ${workId} not found` },
      });
    }
  }

  private notFound(id: string): NotFoundException {
    return new NotFoundException({
      error: { code: ERROR_CODES.CHAPTER_NOT_FOUND, message: `Chapter ${id} not found` },
    });
  }

  private forbidden(): ForbiddenException {
    return new ForbiddenException({
      error: { code: ERROR_CODES.FORBIDDEN, message: "Cross-tenant access" },
    });
  }

  private toSummary(c: {
    id: string;
    workId: string;
    volumeId: string;
    number: number;
    order: number;
    title: string;
    status: string;
    flags: string[];
    wordCount: number;
    goal: string | null;
    conflictScore?: number | null;
    excitementCount?: number | null;
    summary: string | null;
    digest?: string | null;
    digestVersion?: number;
    // 三个字段齐时输出 summaryState（update/detail 走全行查询会带；list 不带）
    summaryEditedAt?: Date | null;
    summaryHash?: string | null;
    contentHash?: string | null;
    version: number;
    updatedAt: Date;
  }): ChapterSummary {
    const hasFreshness =
      c.summaryEditedAt !== undefined &&
      c.summaryHash !== undefined &&
      c.contentHash !== undefined;
    return {
      id: c.id,
      workId: c.workId,
      volumeId: c.volumeId,
      number: c.number,
      order: c.order,
      title: c.title,
      status: c.status as ChapterStatus,
      flags: c.flags as ChapterFlag[],
      wordCount: c.wordCount,
      goal: c.goal,
      summary: c.summary,
      conflictScore: c.conflictScore ?? null,
      excitementCount: c.excitementCount ?? null,
      summaryState: hasFreshness
        ? this.summaryStateOf({
            summary: c.summary,
            summaryEditedAt: c.summaryEditedAt ?? null,
            summaryHash: c.summaryHash ?? null,
            contentHash: c.contentHash ?? null,
          })
        : undefined,
      version: c.version,
      updatedAt: c.updatedAt.toISOString(),
    };
  }
}

/**
 * §17.3 contentHash：plainText sha256 前 16 字符。
 * null/empty plainText → null（避免 "" 也算签名）。
 */
export function hashPlainText(plain: string | null): string | null {
  if (!plain) return null;
  return createHash("sha256").update(plain).digest("hex").slice(0, 16);
}
