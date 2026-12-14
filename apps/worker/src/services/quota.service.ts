/**
 * §10.5 / D9 Worker 端配额累加（M6.3）
 *
 * worker 不引 api 包（rootDir 限制 + 避免循环依赖），所以这里复制 api 端 quota.service.ts
 * 内的 recordQuotaUsage 等价实现。
 *
 * 调用时机：在 ai-task.processor.ts 的 markSucceeded 后调用一次。
 *   - 每个**成功**的子任务 +1
 *   - failed / cancelled 不计——给用户的"我重试时不应被双扣"承诺
 *   - aggregate 父任务（聚合子的 cost）也不在这里再 +1，避免重复计费
 *
 * 这里刻意**不区分 APP_MODE**：UserQuota 的 byCategory 是用量面板唯一的分类数据源，
 * 单机模式少记会让面板出现恒为 0 的类目。"限额是否执行"由 getUsage 的 enforced 字段
 * 表达，api 端 QuotaService.recordUsage 同口径。
 */
import { getPrisma } from "../db";

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

function dayBucket(now: Date = new Date()): string {
  return new Date(now.getTime() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

function monthBucket(now: Date = new Date()): string {
  return new Date(now.getTime() + TZ_OFFSET_MS).toISOString().slice(0, 7);
}

/**
 * 与 apps/api/src/modules/quota/quota.service.ts mapDbCategoryToAICategory 保持一致。
 * 改动一边记得改另一边。
 */
function mapCategory(dbCategory: string): string {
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

export const quotaUsageService = {
  /**
   * 累加一次 AI 调用到 day + month 两个桶。
   *
   * 注意：opts.skipIfAggregate=true 时跳过——给 aggregateChildrenInto 后的父任务用，
   * 因为子任务已各自累加，父任务再算一次就重复了。
   */
  async record(args: {
    userId: string;
    dbCategory: string;
    costMicroUsd: number;
    skipIfAggregate?: boolean;
  }): Promise<void> {
    if (args.skipIfAggregate) return;
    const prisma = getPrisma();
    const cat = mapCategory(args.dbCategory);
    const now = new Date();
    const day = dayBucket(now);
    const month = monthBucket(now);

    // day bucket：byCategory[cat] +1
    const existingDay = await prisma.userQuota.findUnique({
      where: {
        userId_period_bucket: {
          userId: args.userId,
          period: "day",
          bucket: day,
        },
      },
    });
    const oldByCat =
      (existingDay?.byCategory as Record<string, number> | null) ?? {};
    const newByCategory = {
      ...oldByCat,
      [cat]: (oldByCat[cat] ?? 0) + 1,
    };
    await prisma.userQuota.upsert({
      where: {
        userId_period_bucket: {
          userId: args.userId,
          period: "day",
          bucket: day,
        },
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

    // month bucket：只累 cost（cost 是月维度的关键，调用数月级别意义不大）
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

    // UsageDaily.aiCalls：dashboard「今日 AI 使用次数」与 /stats aiCalls 曲线的数据源。
    // 之前只累 UserQuota（配额）导致这两处永远是 0 —— 这里同口径补一份。
    await prisma.usageDaily.upsert({
      where: { userId_day: { userId: args.userId, day } },
      create: {
        userId: args.userId,
        day,
        aiCalls: 1,
        hourly: [],
      },
      update: { aiCalls: { increment: 1 } },
    });
  },
};
