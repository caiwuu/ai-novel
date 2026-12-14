/**
 * 全书对话引号风格。
 *
 * 为什么不按当前章判断：AI 只要往某一章里插过一段别的引号，那一章的统计就翻盘了，
 * 于是下一次续写跟着错的风格走，越跑越偏。风格是**书**的属性，要看全书票数。
 *
 * 计数下推到 SQL：长篇有几百章、几百万字，全捞进 Node 里数字符太蠢。
 */
import type { PrismaClient } from "@prisma/client";
import type { QuoteStyle } from "../prompts/style-guard";

const cache = new Map<string, { style: QuoteStyle | null; at: number }>();
const TTL_MS = 5 * 60 * 1000;

export async function detectWorkQuoteStyle(
  prisma: PrismaClient,
  workId: string,
): Promise<QuoteStyle | null> {
  const hit = cache.get(workId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.style;

  const rows = await prisma.$queryRaw<Array<{ corner: bigint; curly: bigint }>>`
    SELECT
      COALESCE(SUM(length("plainText") - length(replace("plainText", '「', ''))), 0) AS corner,
      COALESCE(SUM(length("plainText") - length(replace("plainText", '“', ''))), 0) AS curly
    FROM "Chapter"
    WHERE "workId" = ${workId} AND "deletedAt" IS NULL AND "plainText" IS NOT NULL
  `;
  const corner = Number(rows[0]?.corner ?? 0);
  const curly = Number(rows[0]?.curly ?? 0);
  // 全书一句对话都没有（纯设定稿 / 刚开坑）时不猜，交给调用方兜底
  const style: QuoteStyle | null =
    corner === 0 && curly === 0 ? null : corner > curly ? "corner" : "curly";
  cache.set(workId, { style, at: Date.now() });
  return style;
}

/** 作者改了风格、或刚跑完全文替换时清掉缓存 */
export function invalidateQuoteStyle(workId: string): void {
  cache.delete(workId);
}
