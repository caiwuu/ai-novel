import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { escapeLike } from "../../common/like-escape";
import type { GlobalSearchResponse } from "@ai-novel/shared";

const CAP = 5;
/** 摘录时命中词前后各保留的字符数 */
const SNIPPET_PAD = 30;

/**
 * M7.5 全局搜索（⌘K 命令面板）。
 *
 * 4 类并行 ILIKE 查询，各 cap 5：
 *   1. Work：title / tags
 *   2. Chapter：title / plainText（正文命中带上下文摘录）
 *   3. Character：name / aliases / intro
 *   4. WorldEntry：title / summary
 *
 * MVP 用 Prisma contains（PG ILIKE），单用户数据量（几百章内）足够快；
 * 未来数据量上来再切 pg_trgm / tsvector 索引，接口形状不变。
 */
@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(userId: string, q: string): Promise<GlobalSearchResponse> {
    const kw = q.trim();
    if (!kw) {
      return { works: [], chapters: [], characters: [], worldEntries: [] };
    }
    // LIKE 通配符转义：不然搜 "%" 会匹配所有内容（Prisma contains 不转义）
    const kwEscaped = escapeLike(kw);
    const contains = { contains: kwEscaped, mode: "insensitive" as const };

    const [works, chapters, characters, worldEntries] = await Promise.all([
      this.prisma.work.findMany({
        where: {
          userId,
          deletedAt: null,
          OR: [{ title: contains }, { tags: { has: kw } }],
        },
        orderBy: { updatedAt: "desc" },
        take: CAP,
        select: {
          id: true,
          title: true,
          coverColor: true,
          tags: true,
        },
      }),
      this.prisma.chapter.findMany({
        where: {
          deletedAt: null,
          work: { userId, deletedAt: null },
          OR: [{ title: contains }, { plainText: contains }],
        },
        orderBy: { updatedAt: "desc" },
        take: CAP,
        select: {
          id: true,
          number: true,
          title: true,
          plainText: true,
          workId: true,
          work: { select: { title: true } },
        },
      }),
      this.prisma.character.findMany({
        where: {
          work: { userId, deletedAt: null },
          OR: [
            { name: contains },
            { aliases: { has: kw } },
            { intro: contains },
          ],
        },
        orderBy: { updatedAt: "desc" },
        take: CAP,
        select: {
          id: true,
          name: true,
          roleType: true,
          workId: true,
          work: { select: { title: true } },
        },
      }),
      this.prisma.worldEntry.findMany({
        where: {
          work: { userId, deletedAt: null },
          OR: [{ title: contains }, { summary: contains }],
        },
        orderBy: { updatedAt: "desc" },
        take: CAP,
        select: {
          id: true,
          title: true,
          category: true,
          workId: true,
          work: { select: { title: true } },
        },
      }),
    ]);

    // 命中作品的字数聚合（同 works.service 模式）
    const wordSums =
      works.length > 0
        ? await this.prisma.chapter.groupBy({
            by: ["workId"],
            where: { workId: { in: works.map((w) => w.id) }, deletedAt: null },
            _sum: { wordCount: true },
          })
        : [];
    const wordsByWork = new Map(
      wordSums.map((g) => [g.workId, g._sum.wordCount ?? 0]),
    );

    return {
      works: works.map((w) => ({
        id: w.id,
        title: w.title,
        coverColor: w.coverColor,
        words: wordsByWork.get(w.id) ?? 0,
        tags: w.tags ?? [],
      })),
      chapters: chapters.map((c) => ({
        id: c.id,
        number: c.number,
        title: c.title,
        workId: c.workId,
        workTitle: c.work.title,
        snippet: makeSnippet(c.plainText, kw),
      })),
      characters: characters.map((c) => ({
        id: c.id,
        name: c.name,
        roleType: c.roleType,
        workId: c.workId,
        workTitle: c.work.title,
      })),
      worldEntries: worldEntries.map((e) => ({
        id: e.id,
        title: e.title,
        category: e.category,
        workId: e.workId,
        workTitle: e.work.title,
      })),
    };
  }
}

/** plainText 命中 → 取命中位置前后各 SNIPPET_PAD 字；未命中（仅标题命中）→ null */
function makeSnippet(plainText: string | null, kw: string): string | null {
  if (!plainText) return null;
  const idx = plainText.toLowerCase().indexOf(kw.toLowerCase());
  if (idx < 0) return null;
  const start = Math.max(0, idx - SNIPPET_PAD);
  const end = Math.min(plainText.length, idx + kw.length + SNIPPET_PAD);
  return (
    (start > 0 ? "…" : "") +
    plainText.slice(start, end).replace(/\s+/g, " ") +
    (end < plainText.length ? "…" : "")
  );
}
