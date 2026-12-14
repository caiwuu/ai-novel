import { Controller, Get, Req } from "@nestjs/common";
import type { Request } from "express";
import { PrismaService } from "../../prisma/prisma.service";
import { WorksService } from "../works/works.service";
import { getTenant } from "../../common/tenant-context";
import type { DashboardResponse } from "@ai-novel/shared";

const TZ_OFFSET_MIN = 8 * 60; // 中国默认时区，统一用 UTC+8 算"今日"

function todayKey(d = new Date()): string {
  const local = new Date(d.getTime() + TZ_OFFSET_MIN * 60_000);
  return local.toISOString().slice(0, 10);
}

@Controller("dashboard")
export class DashboardController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly works: WorksService,
  ) {}

  /**
   * GET /api/v1/dashboard
   * 把"问候 + 今日 + 最近 + 钉选 + 总览"一次性给前端，避免首屏 N 次抖。
   */
  @Get()
  async get(@Req() req: Request): Promise<DashboardResponse> {
    const { userId } = getTenant(req);

    const [user, today, recentRows, totalsAgg, totalChaptersAgg, totalWorks, lastChapter] =
      await Promise.all([
        this.prisma.user.findUnique({ where: { id: userId } }),
        this.prisma.usageDaily.findUnique({
          where: { userId_day: { userId, day: todayKey() } },
        }),
        this.prisma.work.findMany({
          where: { userId, deletedAt: null },
          orderBy: { updatedAt: "desc" },
          take: 8,
        }),
        this.prisma.chapter.aggregate({
          where: { deletedAt: null, work: { userId, deletedAt: null } },
          _sum: { wordCount: true },
        }),
        this.prisma.chapter.count({
          where: { deletedAt: null, work: { userId, deletedAt: null } },
        }),
        this.prisma.work.count({ where: { userId, deletedAt: null } }),
        // 优先「有正文、最近改过」的章：大纲导入会一口气建出十来个空章，
        // 它们的 updatedAt 最新，但作者真正写到的是前面那章
        this.prisma.chapter.findFirst({
          where: { deletedAt: null, wordCount: { gt: 0 }, work: { userId, deletedAt: null } },
          orderBy: { updatedAt: "desc" },
          select: {
            id: true,
            number: true,
            title: true,
            wordCount: true,
            plainText: true,
            updatedAt: true,
            work: { select: { id: true, title: true } },
          },
        }),
      ]);

    const continueChapter =
      lastChapter ??
      (await this.prisma.chapter.findFirst({
        where: { deletedAt: null, work: { userId, deletedAt: null } },
        orderBy: [{ work: { updatedAt: "desc" } }, { order: "asc" }],
        select: {
          id: true,
          number: true,
          title: true,
          wordCount: true,
          plainText: true,
          updatedAt: true,
          work: { select: { id: true, title: true } },
        },
      }));

    const recentIds = recentRows.map((r) => r.id);
    const wordSums = recentIds.length
      ? await this.prisma.chapter.groupBy({
          by: ["workId"],
          where: { workId: { in: recentIds }, deletedAt: null },
          _sum: { wordCount: true },
        })
      : [];
    const wordsByWork = new Map(
      wordSums.map((g) => [g.workId, g._sum.wordCount ?? 0]),
    );

    const recent = recentRows.map((row) =>
      this.works.toSummary(row, wordsByWork.get(row.id) ?? 0),
    );

    const name = user?.displayName ?? "本地作者";
    const subtitle = pickSubtitle(today?.wordsWritten ?? 0);

    return {
      greeting: { name, subtitle },
      today: {
        words: today?.wordsWritten ?? 0,
        minutes: today?.minutesActive ?? 0,
        chapters: today?.chaptersDone ?? 0,
        aiCalls: today?.aiCalls ?? 0,
      },
      recent,
      continueWriting: continueChapter
        ? {
            workId: continueChapter.work.id,
            workTitle: continueChapter.work.title,
            chapterId: continueChapter.id,
            chapterNumber: continueChapter.number,
            chapterTitle: continueChapter.title,
            wordCount: continueChapter.wordCount,
            tail: (continueChapter.plainText ?? "").replace(/\s+/g, " ").trim().slice(-80),
            updatedAt: continueChapter.updatedAt.toISOString(),
          }
        : null,
      pinned: [], // M2 引入「钉选」字段后再填；M1 先空数组
      totals: {
        works: totalWorks,
        chapters: totalChaptersAgg,
        words: totalsAgg._sum.wordCount ?? 0,
      },
    };
  }
}

function pickSubtitle(wordsToday: number): string {
  if (wordsToday >= 3000) return "今天文思泉涌，状态正好。";
  if (wordsToday >= 1000) return "已经开张，再来一段。";
  if (wordsToday > 0) return "热身完毕，进入正题吧。";
  return "今天还没动笔，要不要先读一读上一章？";
}
