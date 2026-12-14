import { ulid } from "ulid";
import type { PrismaService } from "../../prisma/prisma.service";
import { AI_TASKS_QUEUE, getQueue } from "./queue";
import type { QuotaService } from "../quota/quota.service";

const DEBOUNCE_MS = 5 * 60 * 1000;

/**
 * §18.7 全书 analyze_full 入队 + 5min 防抖。
 * - 5min 内已有成功的 AnalysisReport → 返回它的 reportId
 * - 5min 内已有进行中的 analyze_full → 返回它的 parentTaskId
 *
 * 父任务在 worker 里编排：拉所有章节 → 缺 digest 入队 chapter_digest → 缺 chapter_check 入队 →
 * 等 children → 三 reducer（consistency_full / pacing_check / core_check）→ 写 AnalysisReport。
 * 这里的 `enqueueAnalyzeFull` 只创建父 task 一条，不预先把 children 全建出来。
 */
export async function enqueueAnalyzeFull(
  prisma: PrismaService,
  input: { userId: string; workId: string },
  /** §10.5 saas 模式必传；single 模式可省略 */
  quota?: QuotaService,
): Promise<{
  parentTaskId: string;
  skipped?: true;
  cachedReportId?: string;
}> {
  const work = await prisma.work.findFirst({
    where: { id: input.workId, userId: input.userId, deletedAt: null },
    select: { id: true },
  });
  if (!work) throw new Error(`WORK_NOT_FOUND: ${input.workId}`);

  const cutoff = new Date(Date.now() - DEBOUNCE_MS);

  // 1) 进行中的父任务
  const running = await prisma.aITask.findFirst({
    where: {
      userId: input.userId,
      type: "analyze_full",
      refKind: "work",
      refId: input.workId,
      status: { in: ["pending", "queued", "running"] },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (running) return { parentTaskId: running.id, skipped: true };

  // 2) 5min 内的 cached report
  const recent = await prisma.analysisReport.findFirst({
    where: { workId: input.workId, generatedAt: { gte: cutoff } },
    orderBy: { generatedAt: "desc" },
    select: { id: true },
  });
  if (recent) {
    // 仍然返回一个"假" parentTaskId 给前端复用 SSE 流？
    // 这里直接返 cachedReportId，前端走 GET /reports/:id。
    return {
      parentTaskId: "(cached)",
      skipped: true,
      cachedReportId: recent.id,
    };
  }

  if (quota) await quota.assertCanCall(input.userId, "work_analysis");

  const parentId = `t_${ulid()}_az`;
  await prisma.aITask.create({
    data: {
      id: parentId,
      userId: input.userId,
      workId: input.workId,
      type: "analyze_full",
      category: "work_analysis",
      status: "pending",
      input: { workId: input.workId },
      refKind: "work",
      refId: input.workId,
    },
  });
  await getQueue().add("analyze_full", { taskId: parentId });
  return { parentTaskId: parentId };
}
