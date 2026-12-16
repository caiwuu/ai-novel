import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { MailService } from "../mail/mail.service";
import { getApiRedis, getQueue } from "../ai-tasks/queue";
import { getExportsQueue } from "../exports/queue";

export interface SiteSettingsData {
  siteName: string;
  registrationEnabled: boolean;
  defaultPlan: "free" | "pro" | "team";
  announcement: string;
}

const DEFAULT_SITE_SETTINGS: SiteSettingsData = {
  siteName: "AI小说工坊",
  registrationEnabled: true,
  defaultPlan: "free",
  announcement: "",
};

const SITE_SETTINGS_KEY = "site_settings";

function formatDayUtc8(d: Date): string {
  const shifted = new Date(d.getTime() + 8 * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

@Injectable()
export class OpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
  ) {}

  async getSiteSettings(): Promise<SiteSettingsData> {
    try {
      const row = await this.prisma.siteConfig.findUnique({
        where: { key: SITE_SETTINGS_KEY },
      });
      if (!row || !row.value || typeof row.value !== "object") {
        return { ...DEFAULT_SITE_SETTINGS };
      }
      const v = row.value as Partial<SiteSettingsData>;
      return {
        siteName:
          typeof v.siteName === "string" && v.siteName.trim()
            ? v.siteName.trim()
            : DEFAULT_SITE_SETTINGS.siteName,
        registrationEnabled:
          typeof v.registrationEnabled === "boolean"
            ? v.registrationEnabled
            : DEFAULT_SITE_SETTINGS.registrationEnabled,
        defaultPlan:
          v.defaultPlan === "pro" || v.defaultPlan === "team"
            ? v.defaultPlan
            : "free",
        announcement: typeof v.announcement === "string" ? v.announcement : "",
      };
    } catch {
      return { ...DEFAULT_SITE_SETTINGS };
    }
  }

  async updateSiteSettings(
    patch: Partial<SiteSettingsData>,
  ): Promise<SiteSettingsData> {
    const current = await this.getSiteSettings();
    const next: SiteSettingsData = {
      siteName:
        typeof patch.siteName === "string" && patch.siteName.trim()
          ? patch.siteName.trim().slice(0, 40)
          : current.siteName,
      registrationEnabled:
        typeof patch.registrationEnabled === "boolean"
          ? patch.registrationEnabled
          : current.registrationEnabled,
      defaultPlan:
        patch.defaultPlan === "free" ||
        patch.defaultPlan === "pro" ||
        patch.defaultPlan === "team"
          ? patch.defaultPlan
          : current.defaultPlan,
      announcement:
        typeof patch.announcement === "string"
          ? patch.announcement.trim().slice(0, 300)
          : current.announcement,
    };

    await this.prisma.siteConfig.upsert({
      where: { key: SITE_SETTINGS_KEY },
      create: {
        key: SITE_SETTINGS_KEY,
        value: next as unknown as Prisma.InputJsonValue,
      },
      update: {
        value: next as unknown as Prisma.InputJsonValue,
      },
    });
    return next;
  }

  getRuntimeInfo() {
    const oauthProviders: string[] = [];
    if (this.config.get<string>("GOOGLE_CLIENT_ID")) oauthProviders.push("google");
    if (this.config.get<string>("GITHUB_CLIENT_ID")) oauthProviders.push("github");
    const mem = process.memoryUsage();
    return {
      appMode: this.config.get<string>("APP_MODE", "single"),
      llmBaseUrl: this.config.get<string>("LLM_BASE_URL", ""),
      llmModel: this.config.get<string>("LLM_DEFAULT_MODEL", ""),
      llmMock: this.config.get<string>("LLM_MOCK", "0") === "1",
      llmThinking: this.config.get<string>("LLM_THINKING", ""),
      oauthProviders,
      smtpConfigured: this.mail.enabled,
      appPublicUrl: this.config.get<string>("APP_PUBLIC_URL", ""),
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
      memoryRssMb: Math.round(mem.rss / 1024 / 1024),
      memoryHeapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
      memoryHeapTotalMb: Math.round(mem.heapTotal / 1024 / 1024),
    };
  }

  private async getQueueStats() {
    const readQueue = async (q: ReturnType<typeof getQueue>) => {
      try {
        const c = await q.getJobCounts(
          "waiting",
          "active",
          "completed",
          "failed",
          "delayed",
        );
        return {
          waiting: c.waiting ?? 0,
          active: c.active ?? 0,
          completed: c.completed ?? 0,
          failed: c.failed ?? 0,
          delayed: c.delayed ?? 0,
          ok: true,
        };
      } catch {
        return {
          waiting: 0,
          active: 0,
          completed: 0,
          failed: 0,
          delayed: 0,
          ok: false,
        };
      }
    };
    const [aiTasks, exports] = await Promise.all([
      readQueue(getQueue()),
      readQueue(getExportsQueue()),
    ]);
    return { aiTasks, exports };
  }

  async getOverview(daysRaw = 14) {
    const days = daysRaw === 7 || daysRaw === 30 ? daysRaw : 14;
    const now = new Date();
    const todayStr = formatDayUtc8(now);
    const d7 = new Date(now.getTime() - 7 * 86400 * 1000);
    const dRange = new Date(now.getTime() - (days - 1) * 86400 * 1000);
    const todayStart = new Date(`${todayStr}T00:00:00+08:00`);
    const day7Str = formatDayUtc8(d7);
    const dayRangeStr = formatDayUtc8(dRange);

    const [
      totalUsers,
      newUsersToday,
      newUsers7d,
      suspendedUsers,
      planGroups,
      totalWorks,
      totalChapters,
      chapterWordsAgg,
      aiTaskStats,
      aiTaskTodayAgg,
      aiTaskCostAgg,
      aiTaskRangeRows,
      recentFailureRows,
      dailyUsageRows,
      recentSignups,
      activeUsersTodayRows,
      activeUsers7dRows,
      queues,
    ] = await Promise.all([
      this.prisma.user.count({ where: { id: { not: "local" } } }),
      this.prisma.user.count({
        where: { id: { not: "local" }, createdAt: { gte: todayStart } },
      }),
      this.prisma.user.count({
        where: { id: { not: "local" }, createdAt: { gte: d7 } },
      }),
      this.prisma.user.count({
        where: { id: { not: "local" }, isSuspended: true },
      }),
      this.prisma.user.groupBy({
        by: ["plan"],
        where: { id: { not: "local" } },
        _count: { _all: true },
      }),
      this.prisma.work.count({ where: { deletedAt: null } }),
      this.prisma.chapter.count({ where: { deletedAt: null } }),
      this.prisma.chapter.aggregate({
        where: { deletedAt: null },
        _sum: { wordCount: true },
      }),
      this.prisma.aITask.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      this.prisma.aITask.aggregate({
        where: { createdAt: { gte: todayStart } },
        _count: { _all: true },
        _sum: { costMicroUsd: true },
      }),
      this.prisma.aITask.aggregate({
        _sum: { costMicroUsd: true, promptTokens: true, completionTokens: true },
      }),
      this.prisma.aITask.findMany({
        where: { createdAt: { gte: dRange } },
        select: {
          type: true,
          status: true,
          costMicroUsd: true,
          startedAt: true,
          finishedAt: true,
          createdAt: true,
        },
      }),
      this.prisma.aITask.findMany({
        where: { status: "failed" },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: {
          id: true,
          type: true,
          error: true,
          createdAt: true,
          user: { select: { email: true } },
        },
      }),
      this.prisma.usageDaily.groupBy({
        by: ["day"],
        where: { day: { gte: dayRangeStr } },
        _sum: { wordsWritten: true, aiCalls: true, minutesActive: true },
        _count: { userId: true },
        orderBy: { day: "asc" },
      }),
      this.prisma.user.findMany({
        where: { id: { not: "local" }, createdAt: { gte: dRange } },
        select: { createdAt: true },
      }),
      this.prisma.usageDaily.findMany({
        where: { day: todayStr, userId: { not: "local" } },
        select: { userId: true },
        distinct: ["userId"],
      }),
      this.prisma.usageDaily.findMany({
        where: { day: { gte: day7Str }, userId: { not: "local" } },
        select: { userId: true },
        distinct: ["userId"],
      }),
      this.getQueueStats(),
    ]);

    const statusMap: Record<string, number> = {};
    let totalAiTasks = 0;
    for (const row of aiTaskStats) {
      statusMap[row.status] = row._count._all;
      totalAiTasks += row._count._all;
    }

    const planDistribution: Record<"free" | "pro" | "team", number> = {
      free: 0,
      pro: 0,
      team: 0,
    };
    for (const p of planGroups) {
      if (p.plan === "free" || p.plan === "pro" || p.plan === "team") {
        planDistribution[p.plan] = p._count._all;
      }
    }

    // 聚合窗口内每日成本 & 任务类型指标
    const costByDay = new Map<string, number>();
    const aiCallsByDayFallback = new Map<string, number>();
    const typeAgg = new Map<
      string,
      { count: number; failed: number; costMicroUsd: number; durSum: number; durN: number }
    >();
    for (const t of aiTaskRangeRows) {
      const day = formatDayUtc8(t.createdAt);
      costByDay.set(day, (costByDay.get(day) ?? 0) + (t.costMicroUsd ?? 0));
      aiCallsByDayFallback.set(day, (aiCallsByDayFallback.get(day) ?? 0) + 1);
      const cur = typeAgg.get(t.type) ?? {
        count: 0,
        failed: 0,
        costMicroUsd: 0,
        durSum: 0,
        durN: 0,
      };
      cur.count += 1;
      if (t.status === "failed") cur.failed += 1;
      cur.costMicroUsd += t.costMicroUsd ?? 0;
      if (t.startedAt && t.finishedAt) {
        cur.durSum += Math.max(0, t.finishedAt.getTime() - t.startedAt.getTime());
        cur.durN += 1;
      }
      typeAgg.set(t.type, cur);
    }

    const usageByDay = new Map(dailyUsageRows.map((r) => [r.day, r]));
    const signupsByDay = new Map<string, number>();
    for (const u of recentSignups) {
      const day = formatDayUtc8(u.createdAt);
      signupsByDay.set(day, (signupsByDay.get(day) ?? 0) + 1);
    }

    const dailyTrend: Array<{
      day: string;
      newUsers: number;
      activeUsers: number;
      wordsWritten: number;
      aiCalls: number;
      costMicroUsd: number;
    }> = [];
    for (let i = days - 1; i >= 0; i--) {
      const day = formatDayUtc8(new Date(now.getTime() - i * 86400 * 1000));
      const u = usageByDay.get(day);
      dailyTrend.push({
        day,
        newUsers: signupsByDay.get(day) ?? 0,
        activeUsers: u?._count.userId ?? 0,
        wordsWritten: u?._sum.wordsWritten ?? 0,
        aiCalls: Math.max(u?._sum.aiCalls ?? 0, aiCallsByDayFallback.get(day) ?? 0),
        costMicroUsd: costByDay.get(day) ?? 0,
      });
    }

    const aiByType = [...typeAgg.entries()]
      .map(([type, v]) => ({
        type,
        count: v.count,
        failed: v.failed,
        costMicroUsd: v.costMicroUsd,
        avgDurationMs: v.durN > 0 ? Math.round(v.durSum / v.durN) : null,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);

    const recentFailures = recentFailureRows.map((r) => {
      const errObj = r.error as { message?: string; code?: string } | null;
      return {
        id: r.id,
        type: r.type,
        userEmail: r.user?.email ?? "—",
        errorMessage:
          errObj && typeof errObj === "object"
            ? errObj.message ?? errObj.code ?? "未知错误"
            : "未知错误",
        createdAt: r.createdAt.toISOString(),
      };
    });

    return {
      days,
      kpis: {
        totalUsers,
        newUsersToday,
        newUsers7d,
        suspendedUsers,
        dau: activeUsersTodayRows.length,
        wau: activeUsers7dRows.length,
        totalWorks,
        totalChapters,
        totalWords: chapterWordsAgg._sum.wordCount ?? 0,
        totalAiTasks,
        todayAiCalls: aiTaskTodayAgg._count._all,
        todayCostMicroUsd: Number(aiTaskTodayAgg._sum?.costMicroUsd ?? 0),
        aiSucceeded: statusMap.succeeded ?? 0,
        aiFailed: statusMap.failed ?? 0,
        aiRunning: (statusMap.running ?? 0) + (statusMap.pending ?? 0),
        totalCostMicroUsd: Number(aiTaskCostAgg._sum?.costMicroUsd ?? 0),
        totalTokensIn: Number(aiTaskCostAgg._sum?.promptTokens ?? 0),
        totalTokensOut: Number(aiTaskCostAgg._sum?.completionTokens ?? 0),
      },
      planDistribution,
      dailyTrend,
      aiByType,
      recentFailures,
      queues,
    };
  }

  async listUsers(params: {
    q?: string;
    plan?: string;
    status?: string;
    sort?: string;
    page?: number;
    pageSize?: number;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(50, Math.max(5, params.pageSize ?? 20));
    const where: Prisma.UserWhereInput = {};

    if (params.q?.trim()) {
      const q = params.q.trim();
      where.OR = [
        { email: { contains: q, mode: "insensitive" } },
        { displayName: { contains: q, mode: "insensitive" } },
        { id: { contains: q } },
      ];
    }
    if (params.plan && ["free", "pro", "team"].includes(params.plan)) {
      where.plan = params.plan;
    }
    if (params.status === "active") where.isSuspended = false;
    if (params.status === "suspended") where.isSuspended = true;

    const [total, summaryAll, summaryPaid, summarySuspended, users] =
      await Promise.all([
        this.prisma.user.count({ where }),
        this.prisma.user.count({ where: { id: { not: "local" } } }),
        this.prisma.user.count({
          where: { id: { not: "local" }, plan: { in: ["pro", "team"] } },
        }),
        this.prisma.user.count({
          where: { id: { not: "local" }, isSuspended: true },
        }),
        this.prisma.user.findMany({
          where,
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            email: true,
            displayName: true,
            plan: true,
            planExpiresAt: true,
            isSuspended: true,
            passwordHash: true,
            lastSeenAt: true,
            createdAt: true,
            accounts: { select: { provider: true } },
            _count: {
              select: {
                works: { where: { deletedAt: null } },
                aiTasks: true,
              },
            },
          },
        }),
      ]);

    const userIds = users.map((u) => u.id);
    const [usageAgg, costAgg, wordsAgg] = userIds.length
      ? await Promise.all([
          this.prisma.usageDaily.groupBy({
            by: ["userId"],
            where: { userId: { in: userIds } },
            _sum: { wordsWritten: true, minutesActive: true, aiCalls: true },
          }),
          this.prisma.aITask.groupBy({
            by: ["userId"],
            where: { userId: { in: userIds } },
            _sum: { costMicroUsd: true },
          }),
          this.prisma.work.findMany({
            where: { userId: { in: userIds }, deletedAt: null },
            select: {
              userId: true,
              chapters: {
                where: { deletedAt: null },
                select: { wordCount: true },
              },
            },
          }),
        ])
      : [[], [], []];

    const usageMap = new Map(usageAgg.map((r) => [r.userId, r._sum]));
    const costMap = new Map(
      costAgg.map((r) => [r.userId, Number(r._sum?.costMicroUsd ?? 0)]),
    );
    const chapterWordMap = new Map<string, { chapters: number; words: number }>();
    for (const w of wordsAgg) {
      const cur = chapterWordMap.get(w.userId) ?? { chapters: 0, words: 0 };
      cur.chapters += w.chapters.length;
      for (const ch of w.chapters) cur.words += ch.wordCount;
      chapterWordMap.set(w.userId, cur);
    }

    const enriched = users.map((u) => {
      const usage = usageMap.get(u.id);
      const cw = chapterWordMap.get(u.id) ?? { chapters: 0, words: 0 };
      return {
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        plan: u.plan,
        planExpiresAt: u.planExpiresAt?.toISOString() ?? null,
        isSuspended: u.isSuspended,
        hasPassword: Boolean(u.passwordHash),
        providers: u.accounts.map((a) => a.provider),
        worksCount: u._count.works,
        chaptersCount: cw.chapters,
        totalWords: cw.words,
        minutesActive: usage?.minutesActive ?? 0,
        aiTasksCount: u._count.aiTasks,
        costMicroUsd: costMap.get(u.id) ?? 0,
        lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
        createdAt: u.createdAt.toISOString(),
      };
    });

    // 支持按消耗/字数/AI 次数排序，方便快速定位重度用户
    if (params.sort === "words") {
      enriched.sort((a, b) => b.totalWords - a.totalWords);
    } else if (params.sort === "ai") {
      enriched.sort((a, b) => b.aiTasksCount - a.aiTasksCount);
    } else if (params.sort === "cost") {
      enriched.sort((a, b) => b.costMicroUsd - a.costMicroUsd);
    } else if (params.sort === "active") {
      enriched.sort(
        (a, b) =>
          (b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0) -
          (a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0),
      );
    }

    const start = (page - 1) * pageSize;
    return {
      total,
      page,
      pageSize,
      summary: {
        all: summaryAll,
        paid: summaryPaid,
        suspended: summarySuspended,
      },
      items: enriched.slice(start, start + pageSize),
    };
  }

  async getUserDetail(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        displayName: true,
        plan: true,
        planExpiresAt: true,
        isSuspended: true,
        passwordHash: true,
        lastSeenAt: true,
        createdAt: true,
        accounts: { select: { provider: true, createdAt: true } },
      },
    });
    if (!user) throw new NotFoundException("用户不存在");

    const now = new Date();
    const todayStr = formatDayUtc8(now);
    const monthStr = todayStr.slice(0, 7);

    const [activeSessions, works, recentTasks, dayQuota, monthQuota] =
      await Promise.all([
        this.prisma.session.count({
          where: { userId, revokedAt: null, expiresAt: { gt: now } },
        }),
        this.prisma.work.findMany({
          where: { userId, deletedAt: null },
          orderBy: { updatedAt: "desc" },
          select: {
            id: true,
            title: true,
            status: true,
            genre: true,
            updatedAt: true,
            chapters: {
              where: { deletedAt: null },
              select: { wordCount: true },
            },
          },
        }),
        this.prisma.aITask.findMany({
          where: { userId },
          orderBy: { createdAt: "desc" },
          take: 15,
          select: {
            id: true,
            type: true,
            status: true,
            modelUsed: true,
            costMicroUsd: true,
            error: true,
            startedAt: true,
            finishedAt: true,
            createdAt: true,
          },
        }),
        this.prisma.userQuota.findUnique({
          where: { userId_period_bucket: { userId, period: "day", bucket: todayStr } },
        }),
        this.prisma.userQuota.findUnique({
          where: {
            userId_period_bucket: { userId, period: "month", bucket: monthStr },
          },
        }),
      ]);

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        plan: user.plan,
        planExpiresAt: user.planExpiresAt?.toISOString() ?? null,
        isSuspended: user.isSuspended,
        hasPassword: Boolean(user.passwordHash),
        providers: user.accounts.map((a) => ({
          provider: a.provider,
          createdAt: a.createdAt.toISOString(),
        })),
        activeSessions,
        lastSeenAt: user.lastSeenAt?.toISOString() ?? null,
        createdAt: user.createdAt.toISOString(),
      },
      quota: {
        todayCalls: dayQuota?.aiCalls ?? 0,
        todayCostMicroUsd: Number(dayQuota?.costMicroUsd ?? 0),
        monthCalls: monthQuota?.aiCalls ?? 0,
        monthCostMicroUsd: Number(monthQuota?.costMicroUsd ?? 0),
      },
      works: works.map((w) => ({
        id: w.id,
        title: w.title,
        status: w.status,
        genre: w.genre,
        chaptersCount: w.chapters.length,
        totalWords: w.chapters.reduce((s, c) => s + c.wordCount, 0),
        updatedAt: w.updatedAt.toISOString(),
      })),
      recentTasks: recentTasks.map((r) => {
        const errObj = r.error as { message?: string; code?: string } | null;
        return {
          id: r.id,
          type: r.type,
          status: r.status,
          model: r.modelUsed,
          costMicroUsd: r.costMicroUsd,
          errorMessage:
            errObj && typeof errObj === "object"
              ? errObj.message ?? errObj.code ?? null
              : null,
          durationMs:
            r.startedAt && r.finishedAt
              ? Math.max(0, r.finishedAt.getTime() - r.startedAt.getTime())
              : null,
          createdAt: r.createdAt.toISOString(),
        };
      }),
    };
  }

  async updateUser(
    id: string,
    patch: { plan?: string; planExpiresAt?: string | null; isSuspended?: boolean },
  ) {
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("用户不存在");

    const data: Prisma.UserUpdateInput = {};
    if (patch.plan !== undefined) {
      if (!["free", "pro", "team"].includes(patch.plan)) {
        throw new BadRequestException("无效的套餐类型");
      }
      data.plan = patch.plan;
      if (patch.plan === "free" && patch.planExpiresAt === undefined) {
        data.planExpiresAt = null;
      }
    }
    if (patch.planExpiresAt !== undefined) {
      if (patch.planExpiresAt === null || patch.planExpiresAt === "") {
        data.planExpiresAt = null;
      } else {
        const d = new Date(patch.planExpiresAt);
        if (Number.isNaN(d.getTime())) {
          throw new BadRequestException("无效的到期时间格式");
        }
        data.planExpiresAt = d;
      }
    }
    if (typeof patch.isSuspended === "boolean") {
      data.isSuspended = patch.isSuspended;
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data,
      select: {
        id: true,
        email: true,
        plan: true,
        planExpiresAt: true,
        isSuspended: true,
      },
    });

    if (patch.isSuspended === true) {
      await this.prisma.session.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    return updated;
  }

  async revokeUserSessions(userId: string) {
    const res = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { revoked: res.count };
  }

  async resetUserTodayQuota(userId: string) {
    const todayStr = formatDayUtc8(new Date());
    await this.prisma.userQuota.deleteMany({
      where: { userId, period: "day", bucket: todayStr },
    });
    return { ok: true, day: todayStr };
  }

  async listWorks(params: {
    q?: string;
    status?: string;
    sort?: string;
    page?: number;
    pageSize?: number;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(50, Math.max(5, params.pageSize ?? 20));
    const where: Prisma.WorkWhereInput = { deletedAt: null };
    if (params.q?.trim()) {
      const q = params.q.trim();
      where.OR = [
        { title: { contains: q, mode: "insensitive" } },
        { genre: { contains: q, mode: "insensitive" } },
        { user: { email: { contains: q, mode: "insensitive" } } },
      ];
    }
    if (params.status && params.status !== "all") {
      where.status = params.status;
    }

    const [total, rows] = await Promise.all([
      this.prisma.work.count({ where }),
      this.prisma.work.findMany({
        where,
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          title: true,
          genre: true,
          tags: true,
          status: true,
          targetWords: true,
          createdAt: true,
          updatedAt: true,
          user: { select: { id: true, email: true, displayName: true } },
          _count: {
            select: {
              volumes: true,
              characters: true,
              worldEntries: true,
            },
          },
          chapters: {
            where: { deletedAt: null },
            select: { wordCount: true },
          },
        },
      }),
    ]);

    const mapped = rows.map((w) => ({
      id: w.id,
      title: w.title,
      genre: w.genre,
      tags: w.tags,
      status: w.status,
      targetWords: w.targetWords,
      volumesCount: w._count.volumes,
      chaptersCount: w.chapters.length,
      charactersCount: w._count.characters,
      worldEntriesCount: w._count.worldEntries,
      totalWords: w.chapters.reduce((s, c) => s + c.wordCount, 0),
      userId: w.user.id,
      userEmail: w.user.email,
      userName: w.user.displayName,
      createdAt: w.createdAt.toISOString(),
      updatedAt: w.updatedAt.toISOString(),
    }));

    if (params.sort === "words") {
      mapped.sort((a, b) => b.totalWords - a.totalWords);
    } else if (params.sort === "chapters") {
      mapped.sort((a, b) => b.chaptersCount - a.chaptersCount);
    }

    const start = (page - 1) * pageSize;
    return {
      total,
      page,
      pageSize,
      items: mapped.slice(start, start + pageSize),
    };
  }

  async listRecentAiTasks(params: {
    status?: string;
    type?: string;
    q?: string;
    limit?: number;
  }) {
    const take = Math.min(100, Math.max(10, params.limit ?? 60));
    const where: Prisma.AITaskWhereInput = {};
    if (
      params.status &&
      ["pending", "running", "succeeded", "failed", "cancelled"].includes(
        params.status,
      )
    ) {
      where.status = params.status;
    }
    if (params.type?.trim() && params.type !== "all") {
      where.type = params.type.trim();
    }
    if (params.q?.trim()) {
      const q = params.q.trim();
      where.OR = [
        { user: { email: { contains: q, mode: "insensitive" } } },
        { type: { contains: q, mode: "insensitive" } },
        { id: { contains: q } },
      ];
    }

    const [rows, modelGroups] = await Promise.all([
      this.prisma.aITask.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take,
        select: {
          id: true,
          type: true,
          category: true,
          status: true,
          modelUsed: true,
          promptTokens: true,
          completionTokens: true,
          costMicroUsd: true,
          error: true,
          workId: true,
          startedAt: true,
          finishedAt: true,
          createdAt: true,
          user: { select: { email: true, displayName: true } },
        },
      }),
      this.prisma.aITask.groupBy({
        by: ["modelUsed"],
        _count: { _all: true },
        _sum: { costMicroUsd: true, promptTokens: true, completionTokens: true },
        orderBy: { _count: { modelUsed: "desc" } },
        take: 10,
      }),
    ]);

    const workIds = [
      ...new Set(rows.map((r) => r.workId).filter((x): x is string => Boolean(x))),
    ];
    const works = workIds.length
      ? await this.prisma.work.findMany({
          where: { id: { in: workIds } },
          select: { id: true, title: true },
        })
      : [];
    const workTitleMap = new Map(works.map((w) => [w.id, w.title]));

    return {
      models: modelGroups.map((m) => ({
        model: m.modelUsed || "未记录",
        calls: m._count._all,
        costMicroUsd: Number(m._sum?.costMicroUsd ?? 0),
        tokensIn: Number(m._sum?.promptTokens ?? 0),
        tokensOut: Number(m._sum?.completionTokens ?? 0),
      })),
      items: rows.map((r) => {
        const errObj = r.error as { message?: string; code?: string } | null;
        const errorMessage =
          errObj && typeof errObj === "object"
            ? errObj.message ?? errObj.code ?? null
            : null;
        return {
          id: r.id,
          type: r.type,
          category: r.category,
          status: r.status,
          model: r.modelUsed,
          tokensIn: r.promptTokens,
          tokensOut: r.completionTokens,
          costMicroUsd: r.costMicroUsd,
          errorMessage,
          errorRaw: r.error ? JSON.stringify(r.error, null, 2) : null,
          durationMs:
            r.startedAt && r.finishedAt
              ? Math.max(0, r.finishedAt.getTime() - r.startedAt.getTime())
              : null,
          createdAt: r.createdAt.toISOString(),
          userEmail: r.user?.email ?? "—",
          userName: r.user?.displayName ?? null,
          workTitle: r.workId ? (workTitleMap.get(r.workId) ?? null) : null,
        };
      }),
    };
  }

  async getSystemHealth() {
    const dbStart = Date.now();
    let dbOk = true;
    let dbSizeBytes = 0;
    try {
      const sizeRows = await this.prisma.$queryRaw<Array<{ size: bigint }>>`
        SELECT pg_database_size(current_database()) AS size
      `;
      dbSizeBytes = Number(sizeRows[0]?.size ?? 0);
    } catch {
      dbOk = false;
    }
    const dbLatencyMs = Date.now() - dbStart;

    const redisStart = Date.now();
    let redisOk = true;
    let redisMemoryHuman = "—";
    try {
      const redis = getApiRedis();
      await redis.ping();
      const info = await redis.info("memory");
      const m = info.match(/used_memory_human:([^\r\n]+)/);
      if (m) redisMemoryHuman = m[1].trim();
    } catch {
      redisOk = false;
    }
    const redisLatencyMs = Date.now() - redisStart;

    const [
      queues,
      users,
      works,
      chapters,
      characters,
      worldEntries,
      foreshadows,
      aiTasks,
      sessions,
      exportsCount,
    ] = await Promise.all([
      this.getQueueStats(),
      this.prisma.user.count(),
      this.prisma.work.count(),
      this.prisma.chapter.count(),
      this.prisma.character.count(),
      this.prisma.worldEntry.count(),
      this.prisma.foreshadow.count(),
      this.prisma.aITask.count(),
      this.prisma.session.count({ where: { revokedAt: null } }),
      this.prisma.exportTask.count(),
    ]);

    return {
      db: {
        ok: dbOk,
        latencyMs: dbLatencyMs,
        sizeMb: Number((dbSizeBytes / 1024 / 1024).toFixed(2)),
      },
      redis: {
        ok: redisOk,
        latencyMs: redisLatencyMs,
        memory: redisMemoryHuman,
      },
      queues,
      tables: [
        { name: "User（用户）", count: users },
        { name: "Work（作品）", count: works },
        { name: "Chapter（章节）", count: chapters },
        { name: "Character（人物）", count: characters },
        { name: "WorldEntry（世界观）", count: worldEntries },
        { name: "Foreshadow（伏笔）", count: foreshadows },
        { name: "AITask（AI 任务）", count: aiTasks },
        { name: "Session（活跃会话）", count: sessions },
        { name: "ExportTask（导出任务）", count: exportsCount },
      ],
      runtime: this.getRuntimeInfo(),
    };
  }

  async sendTestEmail(to: string): Promise<{ ok: true }> {
    const target = to.trim();
    if (!target || !target.includes("@")) {
      throw new BadRequestException("请输入有效的收件邮箱");
    }
    if (!this.mail.enabled) {
      throw new BadRequestException("SMTP 尚未配置");
    }
    await this.mail.send({
      to: target,
      subject: "【AI小说工坊】SMTP 邮件连通性测试",
      text: `这是一封来自 AI小说工坊 运营控制台的测试邮件。\n发送时间：${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}\n如果你收到了这封邮件，说明线上 SMTP 发信链路完全正常。`,
    });
    return { ok: true };
  }
}
