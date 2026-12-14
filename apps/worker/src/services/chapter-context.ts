import { getPrisma } from "../db";
import type { ChapterPromptContext } from "../prompts/chapter-builders";

const PLAINTEXT_MAX_CHARS = 5000;
/** 需要看全文的任务（suggest_scenes）的硬上限，超长章仍要防止 prompt 爆掉 */
const FULLTEXT_MAX_CHARS = 16000;

/**
 * §17.4.2 给 chapter_summary / chapter_digest 任务装 prompt 上下文。
 * 入参 chapterId，从 DB join 出五字段、上一章 summary、本章正文（截 5k）、
 * 已知角色 / 规则 / 伏笔（仅 digest 用）。
 */
export async function loadChapterContext(
  chapterId: string,
  opts: { withRelations?: boolean; fullText?: boolean } = {},
): Promise<ChapterPromptContext> {
  const prisma = getPrisma();
  const chapter = await prisma.chapter.findUnique({
    where: { id: chapterId },
    include: { work: true },
  });
  if (!chapter) throw new Error(`chapter ${chapterId} not found`);

  const work = chapter.work;
  const prevChapter = await prisma.chapter.findFirst({
    where: {
      workId: chapter.workId,
      deletedAt: null,
      order: { lt: chapter.order },
    },
    orderBy: { order: "desc" },
    select: { number: true, title: true, summary: true },
  });

  const ctx: ChapterPromptContext = {
    workTitle: work.title,
    workCore: {
      desire: work.coreDesire,
      obstacle: work.coreObstacle,
      flaw: work.coreFlaw,
      conflict: work.coreConflict,
      cost: work.coreCost,
    },
    chapter: {
      number: chapter.number,
      title: chapter.title,
      goal: chapter.goal,
      // suggest_scenes 必须看到全文：掐掉中间那 40% 会让模型漏掉中段的换场，
      // 而且它给的 anchorText 必须在正文里逐字存在，省略号截断会切出无法匹配的锚点
      plainText: opts.fullText
        ? (chapter.plainText ?? "").slice(0, FULLTEXT_MAX_CHARS)
        : truncatePlainText(chapter.plainText ?? ""),
    },
    prevChapter: prevChapter
      ? {
          number: prevChapter.number,
          title: prevChapter.title,
          summary: prevChapter.summary,
        }
      : undefined,
  };

  if (opts.withRelations) {
    const [chars, rules, fores] = await Promise.all([
      prisma.characterAppearance.findMany({
        where: { chapterId },
        include: { character: { select: { name: true } } },
        orderBy: { count: "desc" },
        take: 8,
      }),
      prisma.worldEntryChapter.findMany({
        where: { chapterId },
        include: { entry: { select: { title: true } } },
        take: 8,
      }),
      prisma.chapterForeshadow.findMany({
        where: { chapterId },
        include: { foreshadow: { select: { title: true } } },
        take: 8,
      }),
    ]);
    ctx.knownCharacters = chars.map((a) => a.character.name);
    ctx.knownWorldRules = rules.map((r) => r.entry.title);
    ctx.knownForeshadows = fores.map((f) => f.foreshadow.title);
  }

  return ctx;
}

function truncatePlainText(text: string): string {
  if (text.length <= PLAINTEXT_MAX_CHARS) return text;
  // 保留头 60% + 尾 40%（开头和结尾对摘要最重要）
  const headLen = Math.floor(PLAINTEXT_MAX_CHARS * 0.6);
  const tailLen = PLAINTEXT_MAX_CHARS - headLen - 30; // 留中间标记字符
  return (
    text.slice(0, headLen) +
    "\n\n（…中间省略…）\n\n" +
    text.slice(text.length - tailLen)
  );
}
