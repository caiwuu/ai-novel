import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { EXCLUDE_ORCHESTRATION_PARENTS } from "../ai-history/parent-task-types";
import { DEFAULT_TARGET_WORDS } from "@ai-novel/shared";
import type {
  WorkStatsAiBreakdown,
  WorkStatsByWorkItem,
  WorkStatsHeatmap,
  WorkStatsOverview,
  WorkStatsTimeseries,
  WorkStatsTimeseriesPoint,
} from "@ai-novel/shared";


@Injectable()
export class WorkStatsService {
  constructor(private readonly prisma: PrismaService) {}

  // -------------------------------------------------------------------------
  // Overview — 4 个数字卡
  // -------------------------------------------------------------------------
  async overview(userId: string): Promise<WorkStatsOverview> {
    const [worksAgg, chaptersAgg, daysAgg, aiAgg] = await Promise.all([
      this.prisma.work.aggregate({
        where: { userId, deletedAt: null },
        _count: { _all: true },
      }),
      this.prisma.chapter.findMany({
        where: { work: { userId, deletedAt: null }, deletedAt: null },
        select: { wordCount: true },
      }),
      this.prisma.usageDaily.findMany({
        where: { userId, wordsWritten: { gt: 0 } },
        select: { day: true, wordsWritten: true },
      }),
      this.prisma.aITask.aggregate({
        where: { userId, status: "succeeded", ...EXCLUDE_ORCHESTRATION_PARENTS },
        _count: { _all: true },
        _sum: { costMicroUsd: true },
      }),
    ]);

    const totalChapters = chaptersAgg.length;
    const totalWords = chaptersAgg.reduce((sum, c) => sum + c.wordCount, 0);
    const totalDays = daysAgg.length;
    return {
      totalWorks: worksAgg._count._all,
      totalChapters,
      totalWords,
      totalDays,
      totalAiCalls: aiAgg._count._all,
      totalCostMicroUsd: aiAgg._sum.costMicroUsd ?? 0,
    };
  }

  // -------------------------------------------------------------------------
  // Timeseries — 日/周/月折线
  // metric: words | cost | aiCalls | minutes
  // -------------------------------------------------------------------------
  async timeseries(
    userId: string,
    opts: {
      metric: "words" | "cost" | "aiCalls" | "minutes";
      period: "day" | "week" | "month";
      since?: string;
      until?: string;
    },
  ): Promise<WorkStatsTimeseries> {
    const since = opts.since ? new Date(opts.since) : daysAgo(90);
    const until = opts.until ? new Date(opts.until) : new Date();

    if (opts.metric === "cost") {
      // 来自 AITask（按 finishedAt / createdAt）
      const tasks = await this.prisma.aITask.findMany({
        where: {
          userId,
          status: "succeeded",
          createdAt: { gte: since, lte: until },
          ...EXCLUDE_ORCHESTRATION_PARENTS,
        },
        select: { createdAt: true, costMicroUsd: true },
      });
      const grouped = bucketSum(
        tasks.map((t) => ({
          date: t.createdAt,
          value: t.costMicroUsd ?? 0,
        })),
        opts.period,
      );
      return { metric: opts.metric, period: opts.period, points: grouped };
    }

    // words / minutes / aiCalls 全来自 UsageDaily
    // 闭区间：untilDay 默认就是"今天"，用开区间会把今天整天排除掉，
    // 于是曲线右端恒为 0，和侧栏「今日写作字数」在同一屏上互相矛盾。
    const sinceDay = formatDayUtc8(since);
    const untilDay = formatDayUtc8(until);
    const rows = await this.prisma.usageDaily.findMany({
      where: { userId, day: { gte: sinceDay, lte: untilDay } },
      select: { day: true, wordsWritten: true, minutesActive: true, aiCalls: true },
    });
    const valueOf = (r: (typeof rows)[number]) => {
      if (opts.metric === "words") return r.wordsWritten;
      if (opts.metric === "minutes") return r.minutesActive;
      return r.aiCalls;
    };
    if (opts.period === "day") {
      const points: WorkStatsTimeseriesPoint[] = rows
        .map((r) => ({ bucket: r.day, value: valueOf(r) }))
        .sort((a, b) => (a.bucket < b.bucket ? -1 : 1));
      return { metric: opts.metric, period: opts.period, points };
    }
    // week / month
    const grouped = bucketSum(
      rows.map((r) => ({ date: parseDayUtc8(r.day), value: valueOf(r) })),
      opts.period,
    );
    return { metric: opts.metric, period: opts.period, points: grouped };
  }

  // -------------------------------------------------------------------------
  // Heatmap — 24×7 活跃时段（基于 Chapter.updatedAt 近似）
  // -------------------------------------------------------------------------
  async heatmap(userId: string, weeks = 12): Promise<WorkStatsHeatmap> {
    const since = daysAgo(weeks * 7);
    // 拉这段时间内有 plainText 的 chapter 更新事件
    // 注：用 UsageDaily.hourly 也是一种思路，但它的累计是按天合并的，不区分作品
    // V1：基于 Chapter.updatedAt 估算（一次保存 = 一次活跃 session，按 wordCount delta 加权）
    const chs = await this.prisma.chapter.findMany({
      where: {
        work: { userId, deletedAt: null },
        deletedAt: null,
        updatedAt: { gte: since },
      },
      select: { updatedAt: true, wordCount: true },
    });

    // 用 (weekday, hour) 作为 key
    const map = new Map<string, { words: number; sessions: number }>();
    for (const c of chs) {
      // UTC+8
      const local = new Date(c.updatedAt.getTime() + 8 * 3600_000);
      const weekday = local.getUTCDay();
      const hour = local.getUTCHours();
      const key = `${weekday}_${hour}`;
      const cur = map.get(key) ?? { words: 0, sessions: 0 };
      // 按 chapter 分摊一份"代表字数"，避免同一章节多次保存相互冲量
      cur.words += Math.max(c.wordCount, 1);
      cur.sessions += 1;
      map.set(key, cur);
    }
    const cells: WorkStatsHeatmap["cells"] = [];
    for (let w = 0; w < 7; w++) {
      for (let h = 0; h < 24; h++) {
        const v = map.get(`${w}_${h}`) ?? { words: 0, sessions: 0 };
        cells.push({ weekday: w, hour: h, words: v.words, sessions: v.sessions });
      }
    }
    return { cells, approximation: "chapter-updated-at" };
  }

  // -------------------------------------------------------------------------
  // ByWork — 各作品对比
  // -------------------------------------------------------------------------
  async byWork(userId: string): Promise<WorkStatsByWorkItem[]> {
    const works = await this.prisma.work.findMany({
      where: { userId, deletedAt: null },
      select: {
        id: true,
        title: true,
        coverColor: true,
        targetWords: true,
        updatedAt: true,
      },
    });
    const workIds = works.map((w) => w.id);
    if (!workIds.length) return [];

    const [chapters, aiTasks] = await Promise.all([
      this.prisma.chapter.findMany({
        where: { workId: { in: workIds }, deletedAt: null },
        select: { workId: true, wordCount: true },
      }),
      this.prisma.aITask.groupBy({
        by: ["workId"],
        where: {
          userId,
          workId: { in: workIds },
          status: "succeeded",
          ...EXCLUDE_ORCHESTRATION_PARENTS,
        },
        _count: { _all: true },
        _sum: { costMicroUsd: true },
      }),
    ]);

    const chMap = new Map<string, { words: number; chapters: number }>();
    for (const c of chapters) {
      const cur = chMap.get(c.workId) ?? { words: 0, chapters: 0 };
      cur.words += c.wordCount;
      cur.chapters += 1;
      chMap.set(c.workId, cur);
    }
    const aiMap = new Map<string, { count: number; cost: number }>();
    for (const a of aiTasks) {
      if (a.workId)
        aiMap.set(a.workId, {
          count: a._count._all,
          cost: a._sum.costMicroUsd ?? 0,
        });
    }
    return works
      .map((w) => {
        const ch = chMap.get(w.id) ?? { words: 0, chapters: 0 };
        const ai = aiMap.get(w.id) ?? { count: 0, cost: 0 };
        const target = w.targetWords ?? DEFAULT_TARGET_WORDS;
        return {
          workId: w.id,
          title: w.title,
          coverColor: w.coverColor,
          totalWords: ch.words,
          targetWords: target,
          progress: target > 0 ? Math.min(1, ch.words / target) : 0,
          totalChapters: ch.chapters,
          aiCalls: ai.count,
          costMicroUsd: ai.cost,
          lastEditAt: w.updatedAt.toISOString(),
        };
      })
      .sort((a, b) => b.totalWords - a.totalWords);
  }

  // -------------------------------------------------------------------------
  // AiBreakdown — 按 6 大类统计 AI 调用数 / 成本
  // -------------------------------------------------------------------------
  async aiBreakdown(
    userId: string,
    opts: { since?: string; until?: string } = {},
  ): Promise<WorkStatsAiBreakdown> {
    const since = opts.since ? new Date(opts.since) : daysAgo(30);
    const until = opts.until ? new Date(opts.until) : new Date();
    const grouped = await this.prisma.aITask.groupBy({
      by: ["category"],
      where: {
        userId,
        status: "succeeded",
        createdAt: { gte: since, lte: until },
        ...EXCLUDE_ORCHESTRATION_PARENTS,
      },
      _count: { _all: true },
      _sum: { costMicroUsd: true },
    });
    const items = grouped.map((g) => ({
      category: g.category,
      count: g._count._all,
      costMicroUsd: g._sum.costMicroUsd ?? 0,
    }));
    return {
      byCategory: items,
      totalCount: items.reduce((s, x) => s + x.count, 0),
      totalCostMicroUsd: items.reduce((s, x) => s + x.costMicroUsd, 0),
    };
  }
}

// ============================================================================
// Helpers
// ============================================================================

function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 24 * 3600_000);
}

/** 把 Date 转 UTC+8 的 YYYY-MM-DD */
function formatDayUtc8(d: Date): string {
  const local = new Date(d.getTime() + 8 * 3600_000);
  return local.toISOString().slice(0, 10);
}

function parseDayUtc8(day: string): Date {
  // day = YYYY-MM-DD（UTC+8 当日 0 点）
  return new Date(`${day}T00:00:00+08:00`);
}

function bucketSum(
  events: Array<{ date: Date; value: number }>,
  period: "day" | "week" | "month",
): WorkStatsTimeseriesPoint[] {
  const map = new Map<string, number>();
  for (const ev of events) {
    const key = bucketKey(ev.date, period);
    map.set(key, (map.get(key) ?? 0) + ev.value);
  }
  return Array.from(map.entries())
    .map(([bucket, value]) => ({ bucket, value }))
    .sort((a, b) => (a.bucket < b.bucket ? -1 : 1));
}

function bucketKey(date: Date, period: "day" | "week" | "month"): string {
  const local = new Date(date.getTime() + 8 * 3600_000);
  if (period === "day") return local.toISOString().slice(0, 10);
  if (period === "month") return local.toISOString().slice(0, 7);
  // week: ISO 周 YYYY-Www
  const tmp = new Date(local);
  const dayNum = (tmp.getUTCDay() + 6) % 7; // 周一 = 0
  tmp.setUTCDate(tmp.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 4));
  const weekNum =
    1 +
    Math.round(
      ((tmp.getTime() - firstThursday.getTime()) / (7 * 24 * 3600_000) -
        3 +
        ((firstThursday.getUTCDay() + 6) % 7)) /
        7,
    );
  return `${tmp.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}`;
}
