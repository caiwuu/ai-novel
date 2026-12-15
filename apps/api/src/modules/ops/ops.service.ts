import { Injectable, BadRequestException, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";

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
    return {
      appMode: this.config.get<string>("APP_MODE", "single"),
      llmBaseUrl: this.config.get<string>("LLM_BASE_URL", ""),
      llmModel: this.config.get<string>("LLM_DEFAULT_MODEL", ""),
      llmMock: this.config.get<string>("LLM_MOCK", "0") === "1",
      llmThinking: this.config.get<string>("LLM_THINKING", ""),
      oauthProviders,
      smtpConfigured: Boolean(this.config.get<string>("SMTP_HOST")),
      appPublicUrl: this.config.get<string>("APP_PUBLIC_URL", ""),
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
    };
  }

  async getOverview() {
    const now = new Date();
    const todayStr = formatDayUtc8(now);
    const d7 = new Date(now.getTime() - 7 * 86400 * 1000);
    const d14 = new Date(now.getTime() - 13 * 86400 * 1000);
    const todayStart = new Date(`${todayStr}T00:00:00+08:00`);
    const day7Str = formatDayUtc8(d7);
    const day14Str = formatDayUtc8(d14);

    const [
      totalUsers,
      newUsersToday,
      newUsers7d,
      suspendedUsers,
      totalWorks,
      totalChapters,
      chapterWordsAgg,
      aiTaskStats,
      aiTaskCostAgg,
      aiTaskByType,
      dailyUsageRows,
      recentSignups,
      activeUsersTodayRows,
      activeUsers7dRows,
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
        _sum: { costMicroUsd: true, promptTokens: true, completionTokens: true },
      }),
      this.prisma.aITask.groupBy({
        by: ["type"],
        _count: { _all: true },
        orderBy: { _count: { type: "desc" } },
        take: 12,
      }),
      this.prisma.usageDaily.groupBy({
        by: ["day"],
        where: { day: { gte: day14Str } },
        _sum: { wordsWritten: true, aiCalls: true, minutesActive: true },
        _count: { userId: true },
        orderBy: { day: "asc" },
      }),
      this.prisma.user.findMany({
        where: { id: { not: "local" }, createdAt: { gte: d14 } },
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
    ]);

    const statusMap: Record<string, number> = {};
    let totalAiTasks = 0;
    for (const row of aiTaskStats) {
      statusMap[row.status] = row._count._all;
      totalAiTasks += row._count._all;
    }

    // 构造完整 14 天时间轴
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
    }> = [];
    for (let i = 13; i >= 0; i--) {
      const day = formatDayUtc8(new Date(now.getTime() - i * 86400 * 1000));
      const u = usageByDay.get(day);
      dailyTrend.push({
        day,
        newUsers: signupsByDay.get(day) ?? 0,
        activeUsers: u?._count.userId ?? 0,
        wordsWritten: u?._sum.wordsWritten ?? 0,
        aiCalls: u?._sum.aiCalls ?? 0,
      });
    }

    return {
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
        aiSucceeded: statusMap.succeeded ?? 0,
        aiFailed: statusMap.failed ?? 0,
        aiRunning: (statusMap.running ?? 0) + (statusMap.pending ?? 0),
        totalCostMicroUsd: Number(aiTaskCostAgg._sum?.costMicroUsd ?? 0),
        totalTokensIn: Number(aiTaskCostAgg._sum?.promptTokens ?? 0),
        totalTokensOut: Number(aiTaskCostAgg._sum?.completionTokens ?? 0),
      },
      dailyTrend,
      aiByType: aiTaskByType.map((r) => ({
        type: r.type,
        count: r._count._all,
      })),
    };
  }

  async listUsers(params: {
    q?: string;
    plan?: string;
    status?: string;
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
      ];
    }
    if (params.plan && ["free", "pro", "team"].includes(params.plan)) {
      where.plan = params.plan;
    }
    if (params.status === "active") where.isSuspended = false;
    if (params.status === "suspended") where.isSuspended = true;

    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          email: true,
          displayName: true,
          plan: true,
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
      costAgg.map((r) => [r.userId, Number(r._sum.costMicroUsd ?? 0)]),
    );
    const chapterWordMap = new Map<string, { chapters: number; words: number }>();
    for (const w of wordsAgg) {
      const cur = chapterWordMap.get(w.userId) ?? { chapters: 0, words: 0 };
      cur.chapters += w.chapters.length;
      for (const ch of w.chapters) cur.words += ch.wordCount;
      chapterWordMap.set(w.userId, cur);
    }

    return {
      total,
      page,
      pageSize,
      items: users.map((u) => {
        const usage = usageMap.get(u.id);
        const cw = chapterWordMap.get(u.id) ?? { chapters: 0, words: 0 };
        return {
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          plan: u.plan,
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
      }),
    };
  }

  async updateUser(
    id: string,
    patch: { plan?: string; isSuspended?: boolean },
  ) {
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("用户不存在");

    const data: Prisma.UserUpdateInput = {};
    if (patch.plan !== undefined) {
      if (!["free", "pro", "team"].includes(patch.plan)) {
        throw new BadRequestException("无效的套餐类型");
      }
      data.plan = patch.plan;
    }
    if (typeof patch.isSuspended === "boolean") {
      data.isSuspended = patch.isSuspended;
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data,
      select: { id: true, email: true, plan: true, isSuspended: true },
    });

    // 停用账号时顺手吊销活跃 refresh session
    if (patch.isSuspended === true) {
      await this.prisma.session.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    return updated;
  }

  async listRecentAiTasks(params: { status?: string; limit?: number }) {
    const take = Math.min(100, Math.max(10, params.limit ?? 50));
    const where: Prisma.AITaskWhereInput = {};
    if (
      params.status &&
      ["pending", "running", "succeeded", "failed", "cancelled"].includes(
        params.status,
      )
    ) {
      where.status = params.status;
    }

    const rows = await this.prisma.aITask.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
      select: {
        id: true,
        type: true,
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
    });

    const workIds = [...new Set(rows.map((r) => r.workId).filter((x): x is string => Boolean(x)))];
    const works = workIds.length
      ? await this.prisma.work.findMany({
          where: { id: { in: workIds } },
          select: { id: true, title: true },
        })
      : [];
    const workTitleMap = new Map(works.map((w) => [w.id, w.title]));

    return rows.map((r) => {
      const errObj = r.error as { message?: string; code?: string } | null;
      const errorMessage =
        errObj && typeof errObj === "object"
          ? errObj.message ?? errObj.code ?? null
          : null;
      return {
        id: r.id,
        type: r.type,
        status: r.status,
        model: r.modelUsed,
        tokensIn: r.promptTokens,
        tokensOut: r.completionTokens,
        costMicroUsd: r.costMicroUsd,
        errorMessage,
        durationMs:
          r.startedAt && r.finishedAt
            ? Math.max(0, r.finishedAt.getTime() - r.startedAt.getTime())
            : null,
        createdAt: r.createdAt.toISOString(),
        userEmail: r.user?.email ?? "—",
        userName: r.user?.displayName ?? null,
        workTitle: r.workId ? (workTitleMap.get(r.workId) ?? null) : null,
      };
    });
  }
}
