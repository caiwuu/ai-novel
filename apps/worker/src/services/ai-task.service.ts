import { getPrisma } from "../db";
import type { AIErrorPayload } from "@ai-novel/shared";
import { quotaUsageService } from "./quota.service";

export interface MarkSucceededOpts {
  output: unknown;
  modelUsed: string;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: number;
  /**
   * §10.5 跳过配额记账。用于"父编排任务"——它们自己不调 LLM，cost 来自子任务聚合，
   * 子任务已各自 record 一次，父再 record 就重复扣了。
   *
   * 默认 false：所有真实调用 LLM 的任务都会 record 一次。
   */
  skipQuota?: boolean;
}

/**
 * §16.4 AI 任务生命周期 DB 写入。
 * pending → running → succeeded/failed/cancelled，单一入口避免散落更新。
 */
export const aiTaskService = {
  async markRunning(taskId: string): Promise<void> {
    await getPrisma().aITask.update({
      where: { id: taskId },
      data: { status: "running", startedAt: new Date() },
    });
  },

  async markSucceeded(taskId: string, opts: MarkSucceededOpts): Promise<void> {
    const prisma = getPrisma();
    const task = await prisma.aITask.update({
      where: { id: taskId },
      data: {
        status: "succeeded",
        finishedAt: new Date(),
        progress: 100,
        output: opts.output as never,
        modelUsed: opts.modelUsed,
        promptTokens: opts.promptTokens,
        completionTokens: opts.completionTokens,
        costMicroUsd: opts.costMicroUsd,
      },
      select: { userId: true, category: true },
    });

    // §10.5 配额累加（仅 saas 模式生效；single 模式 worker 仍会 record，
    // 但表只是被填了一些行，没人查所以无所谓——保持行为简单更不容易出错）
    if (!opts.skipQuota) {
      try {
        await quotaUsageService.record({
          userId: task.userId,
          dbCategory: task.category,
          costMicroUsd: opts.costMicroUsd,
        });
      } catch (e) {
        // 配额累加失败不能影响任务已经成功的事实；只打日志
        // eslint-disable-next-line no-console
        console.warn(`[quota] record failed for task ${taskId}:`, e);
      }
    }
  },

  async markFailed(taskId: string, error: AIErrorPayload): Promise<void> {
    await getPrisma().aITask.update({
      where: { id: taskId },
      data: {
        status: "failed",
        finishedAt: new Date(),
        error: error as never,
      },
    });
  },

  async markCancelled(taskId: string): Promise<void> {
    await getPrisma().aITask.update({
      where: { id: taskId },
      data: { status: "cancelled", finishedAt: new Date() },
    });
  },

  async setProgress(taskId: string, percent: number): Promise<void> {
    await getPrisma().aITask.update({
      where: { id: taskId },
      data: { progress: Math.max(0, Math.min(100, Math.round(percent))) },
    });
  },

  /**
   * P3-F3 §18.7：聚合子任务的 token / 成本到父任务。
   *
   * 用于 analyze_full / consistency_full / onboard_seed_all 这类编排任务：
   * 父任务自身不调 LLM，但用户在 AI 历史页看到的是父任务这一行；
   * 如果不聚合，用户会以为"这次全本分析免费"，与实际账单不符。
   *
   * 聚合规则：
   *   - 取所有 status=succeeded 的子任务（不含取消/失败，避免把失败 token 也算上）
   *   - promptTokens / completionTokens / costMicroUsd 求和
   *   - modelUsed = "aggregate"（区分于真正调 LLM 的任务）
   *   - 即使聚合后总和为 0（例如 consistency_foreshadow 这类不调 LLM 的）也写入 0，
   *     不再误显示为 null
   */
  async aggregateChildrenInto(parentTaskId: string): Promise<void> {
    const prisma = getPrisma();
    const sums = await prisma.aITask.aggregate({
      where: { parentTaskId, status: "succeeded" },
      _sum: {
        promptTokens: true,
        completionTokens: true,
        costMicroUsd: true,
      },
    });
    await prisma.aITask.update({
      where: { id: parentTaskId },
      data: {
        modelUsed: "aggregate",
        promptTokens: sums._sum.promptTokens ?? 0,
        completionTokens: sums._sum.completionTokens ?? 0,
        costMicroUsd: sums._sum.costMicroUsd ?? 0,
      },
    });
  },
};
