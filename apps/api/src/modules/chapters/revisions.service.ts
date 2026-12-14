/**
 * 章节版本快照。
 *
 * 存在的理由：AI 改写 / 润色是破坏性的——polish_full 会把整段按 1.5-2.5 倍重写并
 * 直接覆盖正文，流式插入还会把编辑器撤销栈冲得很深。作者发现"不如原稿"时基本回不去。
 * 所以在覆盖发生**之前**留一份，是这套 AI 工具能被放心使用的前提。
 *
 * 三个来源：
 *   - manual：用户主动点「存一版」
 *   - pre_ai：前端在把 AI 结果写进编辑器之前自动存
 *   - pre_restore：恢复历史版本前，先把当前稿存下来（否则恢复本身又是一次不可逆操作）
 */
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  ERROR_CODES,
  type ChapterRevisionDetail,
  type ChapterRevisionReason,
  type ChapterRevisionSummary,
  type ProseMirrorDoc,
} from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";

/**
 * 每章自动快照的保留上限。
 * 只裁自动产生的（pre_ai / pre_restore）；manual 是用户明确要留的，不参与滚动清理。
 */
const KEEP_AUTO_PER_CHAPTER = 20;

/**
 * 两次自动快照之间的最小间隔。
 * 连点几次 AI 会瞬间生成一串内容几乎相同的快照，把真正有用的旧版本挤出保留窗口。
 */
const AUTO_MIN_INTERVAL_MS = 20_000;

@Injectable()
export class RevisionsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    chapterId: string,
  ): Promise<ChapterRevisionSummary[]> {
    await this.assertChapter(userId, chapterId);
    const rows = await this.prisma.chapterRevision.findMany({
      where: { chapterId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        chapterId: true,
        reason: true,
        note: true,
        wordCount: true,
        createdAt: true,
      },
    });
    return rows.map(toSummary);
  }

  async detail(userId: string, id: string): Promise<ChapterRevisionDetail> {
    const row = await this.prisma.chapterRevision.findUnique({
      where: { id },
    });
    if (!row) throw this.notFound(id);
    await this.assertChapter(userId, row.chapterId);
    return {
      ...toSummary(row),
      contentJson: (row.contentJson as ProseMirrorDoc | null) ?? null,
      plainText: row.plainText,
    };
  }

  /**
   * 把章节当前内容存成一份快照。
   *
   * @returns 新快照；被间隔节流跳过时返回 `{ skipped: true }` 并带上最近那份的 id
   */
  async create(
    userId: string,
    chapterId: string,
    opts: { reason?: ChapterRevisionReason; note?: string | null } = {},
  ): Promise<{ revision: ChapterRevisionSummary; skipped: boolean }> {
    const chapter = await this.assertChapter(userId, chapterId);
    const reason: ChapterRevisionReason = opts.reason ?? "manual";

    // 自动快照做节流；手动存档永远照存（用户明确要留这一刻）
    if (reason !== "manual") {
      const last = await this.prisma.chapterRevision.findFirst({
        where: { chapterId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          chapterId: true,
          reason: true,
          note: true,
          wordCount: true,
          createdAt: true,
          plainText: true,
        },
      });
      const tooSoon =
        last && Date.now() - last.createdAt.getTime() < AUTO_MIN_INTERVAL_MS;
      // 内容一个字没变时也不必再存一份
      const identical = last && last.plainText === (chapter.plainText ?? null);
      if (last && (tooSoon || identical)) {
        return { revision: toSummary(last), skipped: true };
      }
    }

    const created = await this.prisma.chapterRevision.create({
      data: {
        id: newId("rev"),
        chapterId,
        workId: chapter.workId,
        userId,
        reason,
        note: opts.note?.slice(0, 120) ?? null,
        contentJson: (chapter.contentJson as object | null) ?? undefined,
        plainText: chapter.plainText,
        wordCount: chapter.wordCount,
      },
    });

    await this.pruneAuto(chapterId);
    return { revision: toSummary(created), skipped: false };
  }

  /**
   * 恢复到某个历史版本。
   * 恢复前先把当前稿存成 pre_restore，避免"恢复"本身变成又一次不可逆覆盖。
   */
  async restore(
    userId: string,
    revisionId: string,
  ): Promise<{ chapterId: string; backupRevisionId: string }> {
    const rev = await this.prisma.chapterRevision.findUnique({
      where: { id: revisionId },
    });
    if (!rev) throw this.notFound(revisionId);
    const chapter = await this.assertChapter(userId, rev.chapterId);

    const backup = await this.create(userId, rev.chapterId, {
      reason: "pre_restore",
      note: `恢复到 ${rev.createdAt.toISOString().slice(0, 16).replace("T", " ")} 前`,
    });

    await this.prisma.chapter.update({
      where: { id: chapter.id },
      data: {
        contentJson: (rev.contentJson as object | null) ?? undefined,
        plainText: rev.plainText,
        wordCount: rev.wordCount,
        version: { increment: 1 },
      },
    });

    return { chapterId: chapter.id, backupRevisionId: backup.revision.id };
  }

  async remove(userId: string, id: string): Promise<{ ok: true }> {
    const row = await this.prisma.chapterRevision.findUnique({
      where: { id },
      select: { id: true, chapterId: true },
    });
    if (!row) throw this.notFound(id);
    await this.assertChapter(userId, row.chapterId);
    await this.prisma.chapterRevision.delete({ where: { id } });
    return { ok: true };
  }

  // ---------------------------------------------------------------------------

  /** 只裁自动快照，manual 不动 */
  private async pruneAuto(chapterId: string): Promise<void> {
    const autos = await this.prisma.chapterRevision.findMany({
      where: { chapterId, reason: { not: "manual" } },
      orderBy: { createdAt: "desc" },
      skip: KEEP_AUTO_PER_CHAPTER,
      select: { id: true },
    });
    if (autos.length === 0) return;
    await this.prisma.chapterRevision.deleteMany({
      where: { id: { in: autos.map((r) => r.id) } },
    });
  }

  private async assertChapter(userId: string, chapterId: string) {
    const ch = await this.prisma.chapter.findFirst({
      where: { id: chapterId, deletedAt: null, work: { deletedAt: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!ch) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.CHAPTER_NOT_FOUND,
          message: `Chapter ${chapterId} not found`,
        },
      });
    }
    if (ch.work.userId !== userId) {
      throw new ForbiddenException({
        error: { code: ERROR_CODES.FORBIDDEN, message: "Cross-tenant access" },
      });
    }
    return ch;
  }

  private notFound(id: string): NotFoundException {
    return new NotFoundException({
      error: {
        code: ERROR_CODES.REVISION_NOT_FOUND,
        message: `Revision ${id} not found`,
      },
    });
  }
}

function toSummary(r: {
  id: string;
  chapterId: string;
  reason: string;
  note: string | null;
  wordCount: number;
  createdAt: Date;
}): ChapterRevisionSummary {
  return {
    id: r.id,
    chapterId: r.chapterId,
    reason: r.reason as ChapterRevisionReason,
    note: r.note,
    wordCount: r.wordCount,
    createdAt: r.createdAt.toISOString(),
  };
}
