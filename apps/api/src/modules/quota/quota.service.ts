/**
 * §10.5 / D9 配额服务（M6.3）
 *
 * 三个对外方法：
 *   - assertCanCall(userId, dbCategory)：在 AI 任务入队前调用，超额抛 QUOTA_EXCEEDED
 *   - recordUsage(userId, dbCategory, costMicroUsd)：worker 任务成功后通过 HTTP/RPC 调来累加
 *     （现实里是 worker 直连 DB，所以同等逻辑会复制一份在 worker 包里）
 *   - getUsage(userId)：返今日 / 本月用量 + plan 上限，给 Settings 卡片
 *
 * 关键决策：
 *   1. 单机模式（APP_MODE=single）下 assertCanCall 直接放行——避免本地用 AI 还要去查表
 *   2. 计数维度按 5 类（onboarding/analysis/polish/infer/other），数据库里 category 字段
 *      细到 7-8 种，要先映射；映射逻辑和默认配额表都集中在本文件
 *   3. 默认配额是"plan -> {category -> dailyLimit, monthlyCostMicroUsd}"硬编码；
 *      未来要支持"客户定制套餐"，UserQuota 表加一个 customLimits Json 即可，本文件 only 改 lookupLimits()
 */
import { Injectable, ForbiddenException, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { ERROR_CODES, type AICategory } from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";

const PLAN_LIMITS_CONFIG_KEY = "plan_limits";

// =============================================================================
// 配额策略表
// =============================================================================

export type Plan = "free" | "pro" | "team";

export interface PlanLimits {
  /** 每日按 category 限制；-1 表示无限 */
  dailyByCategory: Record<AICategory, number>;
  /** 每日总调用上限（兜底，避免某个 category 全部转移到 other 后绕过） */
  dailyTotal: number;
  /** 每月成本上限（micro USD，1 USD = 1_000_000） */
  monthlyCostMicroUsd: number;
}

/**
 * §10.5 默认配额。
 *
 * 设计原则：
 *   - free：保证用户能"完整跑通一本短篇 demo"——onboarding ~5 次（含失败重试），
 *           analysis ~10 次（每章一次 + 1 次全本），polish ~30 次（一次写作 session 用很多），
 *           infer ~5 次（续写 / inspire 不是高频）
 *   - pro 是 free 的 ~10 倍，team 再 ~4 倍
 *   - dailyTotal 给 dailyByCategory 之和的 ~80%（用户常常集中在一两个 category）
 *
 * 数字保守易调：未来发现 free 用户都卡在 polish，单独把 polish 调高即可。
 */
const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  free: {
    dailyByCategory: {
      onboarding: 5,
      analysis: 10,
      polish: 30,
      infer: 5,
      tools: 20, // M7.3 工作台 4 卡：体验门面，给得稍宽
      other: 5,
    },
    dailyTotal: 60,
    monthlyCostMicroUsd: 1_000_000, // $1
  },
  pro: {
    dailyByCategory: {
      onboarding: 50,
      analysis: 100,
      polish: 300,
      infer: 50,
      tools: 200,
      other: 50,
    },
    dailyTotal: 700,
    monthlyCostMicroUsd: 20_000_000, // $20
  },
  team: {
    dailyByCategory: {
      onboarding: 200,
      analysis: 400,
      polish: 1500,
      infer: 200,
      tools: 1000,
      other: 200,
    },
    dailyTotal: 3000,
    monthlyCostMicroUsd: 100_000_000, // $100
  },
};

// =============================================================================
// 数据库 category → AICategory 映射
// =============================================================================

/**
 * AITask.category 的取值是历史演进的细分，配额计数时要粗化为 5 大类。
 * 落库 category 不变（避免迁移已有 AITask 行）。
 */
export function mapDbCategoryToAICategory(dbCategory: string): AICategory {
  switch (dbCategory) {
    case "onboarding":
      return "onboarding";
    case "chapter_analysis":
    case "work_analysis":
      return "analysis";
    case "polish":
      return "polish";
    case "paragraph_gen":
    case "paragraph_rewrite":
    case "inspire":
      return "infer";
    case "tools":
      return "tools";
    default:
      return "other";
  }
}

// =============================================================================
// 时间桶
// =============================================================================

/**
 * 用 UTC+8（北京时间）切日和月——这是中文用户场景下"今日 / 本月"的预期。
 * 不依赖 server 时区，避免部署到不同区域时配额刷新点漂移。
 */
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

export function dayBucket(now: Date = new Date()): string {
  const d = new Date(now.getTime() + TZ_OFFSET_MS);
  return d.toISOString().slice(0, 10); // YYYY-MM-DD
}

export function monthBucket(now: Date = new Date()): string {
  const d = new Date(now.getTime() + TZ_OFFSET_MS);
  return d.toISOString().slice(0, 7); // YYYY-MM
}

// =============================================================================
// Service
// =============================================================================

@Injectable()
export class QuotaService {
  private readonly logger = new Logger("QuotaService");
  private limitsCache: { data: Record<Plan, PlanLimits>; loadedAt: number } | null = null;
  private readonly CACHE_TTL_MS = 15_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private isSaas(): boolean {
    return this.config.get<string>("APP_MODE", "single") === "saas";
  }

  /** 读取动态配额表（SiteConfig 覆盖默认 PLAN_LIMITS，15s 内存缓存） */
  async getAllPlanLimits(): Promise<Record<Plan, PlanLimits>> {
    if (this.limitsCache && Date.now() - this.limitsCache.loadedAt < this.CACHE_TTL_MS) {
      return this.limitsCache.data;
    }

    const row = await this.prisma.siteConfig.findUnique({
      where: { key: PLAN_LIMITS_CONFIG_KEY },
    });
    const stored =
      row && row.value && typeof row.value === "object"
        ? (row.value as Partial<Record<Plan, Partial<PlanLimits>>>)
        : {};

    const merged = {} as Record<Plan, PlanLimits>;
    for (const plan of ["free", "pro", "team"] as Plan[]) {
      const base = PLAN_LIMITS[plan];
      const ov = stored[plan] ?? {};
      merged[plan] = {
        dailyTotal:
          typeof ov.dailyTotal === "number" && Number.isFinite(ov.dailyTotal)
            ? Math.max(0, Math.round(ov.dailyTotal))
            : base.dailyTotal,
        monthlyCostMicroUsd:
          typeof ov.monthlyCostMicroUsd === "number" &&
          Number.isFinite(ov.monthlyCostMicroUsd)
            ? Math.max(0, Math.round(ov.monthlyCostMicroUsd))
            : base.monthlyCostMicroUsd,
        dailyByCategory: {
          onboarding:
            typeof ov.dailyByCategory?.onboarding === "number"
              ? Math.round(ov.dailyByCategory.onboarding)
              : base.dailyByCategory.onboarding,
          analysis:
            typeof ov.dailyByCategory?.analysis === "number"
              ? Math.round(ov.dailyByCategory.analysis)
              : base.dailyByCategory.analysis,
          polish:
            typeof ov.dailyByCategory?.polish === "number"
              ? Math.round(ov.dailyByCategory.polish)
              : base.dailyByCategory.polish,
          infer:
            typeof ov.dailyByCategory?.infer === "number"
              ? Math.round(ov.dailyByCategory.infer)
              : base.dailyByCategory.infer,
          tools:
            typeof ov.dailyByCategory?.tools === "number"
              ? Math.round(ov.dailyByCategory.tools)
              : base.dailyByCategory.tools,
          other:
            typeof ov.dailyByCategory?.other === "number"
              ? Math.round(ov.dailyByCategory.other)
              : base.dailyByCategory.other,
        },
      };
    }

    this.limitsCache = { data: merged, loadedAt: Date.now() };
    return merged;
  }

  async savePlanLimits(
    patch: Partial<Record<Plan, Partial<PlanLimits>>>,
  ): Promise<Record<Plan, PlanLimits>> {
    const current = await this.getAllPlanLimits();
    const next = { ...current };
    for (const plan of ["free", "pro", "team"] as Plan[]) {
      const p = patch[plan];
      if (!p) continue;
      next[plan] = {
        dailyTotal:
          typeof p.dailyTotal === "number" && Number.isFinite(p.dailyTotal)
            ? Math.max(1, Math.round(p.dailyTotal))
            : current[plan].dailyTotal,
        monthlyCostMicroUsd:
          typeof p.monthlyCostMicroUsd === "number" &&
          Number.isFinite(p.monthlyCostMicroUsd)
            ? Math.max(100_000, Math.round(p.monthlyCostMicroUsd))
            : current[plan].monthlyCostMicroUsd,
        dailyByCategory: {
          ...current[plan].dailyByCategory,
          ...(p.dailyByCategory
            ? Object.fromEntries(
                Object.entries(p.dailyByCategory).map(([k, v]) => [
                  k,
                  typeof v === "number" && Number.isFinite(v)
                    ? Math.max(-1, Math.round(v))
                    : current[plan].dailyByCategory[k as AICategory],
                ]),
              )
            : {}),
        },
      };
    }

    await this.prisma.siteConfig.upsert({
      where: { key: PLAN_LIMITS_CONFIG_KEY },
      update: { value: next as unknown as Prisma.InputJsonValue },
      create: {
        key: PLAN_LIMITS_CONFIG_KEY,
        value: next as unknown as Prisma.InputJsonValue,
      },
    });
    this.limitsCache = null;
    return this.getAllPlanLimits();
  }

  private async getPlanInfo(
    userId: string,
  ): Promise<{ plan: Plan; planExpiresAt: string | null }> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { plan: true, planExpiresAt: true },
    });
    const p = (u?.plan as Plan) ?? "free";
    if (!PLAN_LIMITS[p]) return { plan: "free", planExpiresAt: null };
    if (p !== "free" && u?.planExpiresAt && u.planExpiresAt.getTime() < Date.now()) {
      return { plan: "free", planExpiresAt: null };
    }
    return {
      plan: p,
      planExpiresAt:
        p !== "free" && u?.planExpiresAt ? u.planExpiresAt.toISOString() : null,
    };
  }

  // -------------------------------------------------------------------------
  // assertCanCall - 入队前调用
  // -------------------------------------------------------------------------

  /**
   * 在 AI 任务入队前调用。Single 模式直接放行；SaaS 模式查今日已用 + 本月成本，超限抛 403。
   *
   * 这里只检查"已用 >= 上限"，不预留额度（即不在这里 +1）：
   *   - 因为任务可能失败 / 取消，预扣会让用户体验不公平
   *   - 真正 +1 在 worker markSucceeded 后调 recordUsage（同样在 worker 进程中实现）
   *   - 这种"乐观计费"在并发极高场景会瞬间超额一点点，但对 free/pro/team 这个量级完全可接受
   */
  async assertCanCall(userId: string, dbCategory: string): Promise<void> {
    if (!this.isSaas()) return;

    const cat = mapDbCategoryToAICategory(dbCategory);
    const [{ plan }, allLimits] = await Promise.all([
      this.getPlanInfo(userId),
      this.getAllPlanLimits(),
    ]);
    const limits = allLimits[plan];
    const today = dayBucket();
    const month = monthBucket();

    const [dayRow, monthRow] = await Promise.all([
      this.prisma.userQuota.findUnique({
        where: {
          userId_period_bucket: { userId, period: "day", bucket: today },
        },
      }),
      this.prisma.userQuota.findUnique({
        where: {
          userId_period_bucket: { userId, period: "month", bucket: month },
        },
      }),
    ]);

    // 1) 今日 category 上限
    const catLimit = limits.dailyByCategory[cat];
    if (catLimit !== -1) {
      const usedByCat =
        ((dayRow?.byCategory as Record<string, number> | null) ?? {})[cat] ?? 0;
      if (usedByCat >= catLimit) {
        throw new ForbiddenException({
          error: {
            code: ERROR_CODES.QUOTA_EXCEEDED,
            message: `今日 ${cat} 类型 AI 调用已达上限（${catLimit} 次）。请明日再来或升级套餐。`,
            details: { kind: "daily_category", category: cat, limit: catLimit, used: usedByCat },
          },
        });
      }
    }

    // 2) 今日总数上限
    if (dayRow && dayRow.aiCalls >= limits.dailyTotal) {
      throw new ForbiddenException({
        error: {
          code: ERROR_CODES.QUOTA_EXCEEDED,
          message: `今日 AI 调用总数已达上限（${limits.dailyTotal} 次）。请明日再来或升级套餐。`,
          details: { kind: "daily_total", limit: limits.dailyTotal, used: dayRow.aiCalls },
        },
      });
    }

    // 3) 本月成本上限
    if (
      monthRow &&
      Number(monthRow.costMicroUsd) >= limits.monthlyCostMicroUsd
    ) {
      throw new ForbiddenException({
        error: {
          code: ERROR_CODES.QUOTA_EXCEEDED,
          message: `本月 AI 成本已达上限（$${(limits.monthlyCostMicroUsd / 1_000_000).toFixed(2)}）。请下月再来或升级套餐。`,
          details: {
            kind: "monthly_cost",
            limit: limits.monthlyCostMicroUsd,
            used: Number(monthRow.costMicroUsd),
          },
        },
      });
    }
  }

  // -------------------------------------------------------------------------
  // recordUsage - api 内部同步任务（M7.3 tools）成功后累加
  // 拆两层语义：
  //   1) UsageDaily.aiCalls = 使用统计（dashboard「今日 AI」/ stats 曲线）
  //   2) UserQuota = 分类用量与成本
  // 两者在 single / saas 下都记：UserQuota 的 byCategory 是用量面板唯一的分类来源，
  // 单机模式不记会让面板里只走 API 端的 tools 类目恒为 0。
  // 「是否执行限额」由 getUsage 返回的 enforced 表达，而不是靠少记数据来体现。
  // worker 端 quotaUsageService.record 与此同口径。
  // -------------------------------------------------------------------------
  async recordUsage(
    userId: string,
    dbCategory: string,
    costMicroUsd: number,
  ): Promise<void> {
    const day = dayBucket();
    await this.prisma.usageDaily.upsert({
      where: { userId_day: { userId, day } },
      create: { userId, day, aiCalls: 1, hourly: [] },
      update: { aiCalls: { increment: 1 } },
    });

    await recordQuotaUsage(
      this.prisma as unknown as Parameters<typeof recordQuotaUsage>[0],
      { userId, dbCategory, costMicroUsd },
    );
  }

  // -------------------------------------------------------------------------
  // getUsage - Settings 卡片用
  // -------------------------------------------------------------------------

  async getUsage(userId: string) {
    const today = dayBucket();
    const month = monthBucket();
    const [{ plan, planExpiresAt }, allLimits] = await Promise.all([
      this.getPlanInfo(userId),
      this.getAllPlanLimits(),
    ]);
    const limits = allLimits[plan];

    const [dayRow, monthRow] = await Promise.all([
      this.prisma.userQuota.findUnique({
        where: {
          userId_period_bucket: { userId, period: "day", bucket: today },
        },
      }),
      this.prisma.userQuota.findUnique({
        where: {
          userId_period_bucket: { userId, period: "month", bucket: month },
        },
      }),
    ]);

    const byCategoryRaw =
      (dayRow?.byCategory as Record<string, number> | null) ?? {};
    const byCategory: Partial<
      Record<AICategory, { used: number; limit: number }>
    > = {};
    (Object.keys(limits.dailyByCategory) as AICategory[]).forEach((c) => {
      byCategory[c] = {
        used: byCategoryRaw[c] ?? 0,
        limit: limits.dailyByCategory[c],
      };
    });

    return {
      plan,
      planExpiresAt,
      // single 模式下 assertCanCall 直接放行，限额只是展示用的参考值
      enforced: this.isSaas(),
      today: {
        aiCalls: {
          used: dayRow?.aiCalls ?? 0,
          limit: limits.dailyTotal,
        },
        byCategory,
      },
      month: {
        costMicroUsd: {
          used: monthRow ? Number(monthRow.costMicroUsd) : 0,
          limit: limits.monthlyCostMicroUsd,
        },
      },
      asOfDay: today,
      asOfMonth: month,
    };
  }
}

// =============================================================================
// 工具函数：worker 端复用
// =============================================================================

/**
 * 给定的 prisma 实例上做 quota 累加。
 *
 * 抽出独立函数是因为 worker 包不能直接 import NestJS service（依赖 DI 容器）。
 * 同时 API 端 QuotaService 内部也可以直接调它。
 *
 * 使用 upsert + JSON_SET 风格：直接读出来 +1 写回，没有事务，
 * 但有 (userId, period, bucket) 唯一键 + Prisma 的 update 能在并发下挤掉旧值，
 * 极端并发场景可能丢一两次计数（误差 < 1%），可接受。
 */
export async function recordQuotaUsage(
  prisma: {
    userQuota: {
      findUnique: (args: unknown) => Promise<unknown>;
      upsert: (args: unknown) => Promise<unknown>;
    };
  },
  args: {
    userId: string;
    dbCategory: string;
    costMicroUsd: number;
    now?: Date;
  },
): Promise<void> {
  const cat = mapDbCategoryToAICategory(args.dbCategory);
  const now = args.now ?? new Date();
  const day = dayBucket(now);
  const month = monthBucket(now);

  // 1) day bucket：aiCalls +1, byCategory[cat] +1
  // upsert 不能直接对 JSON 列做 +1，所以读旧值再写——并发下可能丢计数（接受）
  const existingDay = (await prisma.userQuota.findUnique({
    where: {
      userId_period_bucket: { userId: args.userId, period: "day", bucket: day },
    },
  })) as { byCategory?: Record<string, number> | null } | null;
  const newByCategory = {
    ...(existingDay?.byCategory ?? {}),
    [cat]: ((existingDay?.byCategory ?? {})[cat] ?? 0) + 1,
  };
  await prisma.userQuota.upsert({
    where: {
      userId_period_bucket: { userId: args.userId, period: "day", bucket: day },
    },
    create: {
      userId: args.userId,
      period: "day",
      bucket: day,
      aiCalls: 1,
      byCategory: newByCategory,
      costMicroUsd: BigInt(args.costMicroUsd),
    },
    update: {
      aiCalls: { increment: 1 },
      byCategory: newByCategory,
      costMicroUsd: { increment: BigInt(args.costMicroUsd) },
    },
  });

  // 2) month bucket：只累 cost（cost 是月维度的关键，调用数月级别意义不大）
  await prisma.userQuota.upsert({
    where: {
      userId_period_bucket: {
        userId: args.userId,
        period: "month",
        bucket: month,
      },
    },
    create: {
      userId: args.userId,
      period: "month",
      bucket: month,
      aiCalls: 1,
      byCategory: { [cat]: 1 },
      costMicroUsd: BigInt(args.costMicroUsd),
    },
    update: {
      aiCalls: { increment: 1 },
      costMicroUsd: { increment: BigInt(args.costMicroUsd) },
    },
  });
}
