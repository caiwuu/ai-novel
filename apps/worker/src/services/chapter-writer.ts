import { getPrisma } from "../db";
import type {
  ChapterDigestParsed,
  ChapterSummaryParsed,
} from "../prompts/chapter-builders";

/**
 * §17.4.2 把 LLM 解析后的结果写回 Chapter。
 *
 * 关键：用户手改保护 — 如果 *EditedAt > task startedAt，跳过 AI 覆盖。
 * 调用方在调用前应已加载 chapter，把 startedAt 一起传进来。
 */
export const chapterWriter = {
  /**
   * 写 summary。
   * @returns 是否实际写入（false = 用户已手改，跳过）
   */
  async writeSummary(
    chapterId: string,
    parsed: ChapterSummaryParsed,
    contentHashAtStart: string | null,
    taskStartedAt: Date,
  ): Promise<boolean> {
    const prisma = getPrisma();
    const cur = await prisma.chapter.findUnique({
      where: { id: chapterId },
      select: { summaryEditedAt: true, contentHash: true },
    });
    if (!cur) return false;

    if (cur.summaryEditedAt && cur.summaryEditedAt > taskStartedAt) {
      return false; // 用户改过，让用户的赢
    }
    if (cur.contentHash && contentHashAtStart && cur.contentHash !== contentHashAtStart) {
      // 任务跑期间正文又变了 → 这次 summary 已过期，下一轮入队会再来
      return false;
    }

    await prisma.chapter.update({
      where: { id: chapterId },
      data: {
        summary: parsed.summary,
        summaryHash: cur.contentHash, // 记录当时的正文 hash,后续可识别过期
        // 用户主动点了「生成」= 放弃手改锁；运行中竞态已在上方拦截
        summaryEditedAt: null,
      },
    });
    return true;
  },

  async writeDigest(
    chapterId: string,
    parsed: ChapterDigestParsed,
    contentHashAtStart: string | null,
    taskStartedAt: Date,
  ): Promise<boolean> {
    const prisma = getPrisma();
    const cur = await prisma.chapter.findUnique({
      where: { id: chapterId },
      select: {
        digestEditedAt: true,
        contentHash: true,
        digestVersion: true,
      },
    });
    if (!cur) return false;

    if (cur.digestEditedAt && cur.digestEditedAt > taskStartedAt) {
      return false;
    }
    if (cur.contentHash && contentHashAtStart && cur.contentHash !== contentHashAtStart) {
      return false;
    }

    await prisma.chapter.update({
      where: { id: chapterId },
      data: {
        digest: parsed.digest,
        // scenes / beats 以前生成完就扔了，只留 digest 正文。
        // 落库后「场景地点轨迹」和「本章已发生的节拍」才能进入续写上下文。
        scenes: parsed.scenes ?? [],
        beats: (parsed.beats ?? []) as object[],
        digestHash: cur.contentHash,
        digestVersion: { increment: 1 },
        digestEditedAt: null,
      },
    });
    return true;
  },
};
