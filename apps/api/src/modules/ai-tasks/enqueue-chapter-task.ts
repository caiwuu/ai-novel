import { ulid } from "ulid";
import type { PrismaService } from "../../prisma/prisma.service";
import { AI_TASKS_QUEUE, getQueue } from "./queue";
import type { QuotaService } from "../quota/quota.service";

/**
 * §17.4 章节级单任务入队（chapter_summary / chapter_digest）。
 * 与 onboarding 不同，这里没有父子编排，直接走单 job。
 *
 * 60s 防抖：调用方在拉这函数前先查"该 chapter 当前是否已有 pending/running 的同 type 任务"，
 * 是 → 跳过；否 → 入队。
 */
export async function enqueueChapterTask(
  prisma: PrismaService,
  input: {
    userId: string;
    chapterId: string;
    type:
      | "chapter_summary"
      | "chapter_digest"
      | "extract_hooks"
      | "suggest_scenes";
  },
  /** §10.5 saas 模式必传；single 模式可省略 */
  quota?: QuotaService,
): Promise<{ taskId: string; skipped: boolean }> {
  const existing = await prisma.aITask.findFirst({
    where: {
      userId: input.userId,
      type: input.type,
      refKind: "chapter",
      refId: input.chapterId,
      status: { in: ["pending", "queued", "running"] },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (existing) {
    return { taskId: existing.id, skipped: true };
  }

  // 取 workId，方便后续按 work 聚合任务列表
  const ch = await prisma.chapter.findFirst({
    where: { id: input.chapterId, deletedAt: null },
    select: { workId: true },
  });

  if (quota) await quota.assertCanCall(input.userId, "chapter_analysis");

  const suffix =
    input.type === "chapter_summary"
      ? "sum"
      : input.type === "chapter_digest"
        ? "dig"
        : "hook";
  const taskId = `t_${ulid()}_${suffix}`;
  await prisma.aITask.create({
    data: {
      id: taskId,
      userId: input.userId,
      workId: ch?.workId ?? null,
      type: input.type,
      category: "chapter_analysis",
      status: "pending",
      input: { chapterId: input.chapterId },
      refKind: "chapter",
      refId: input.chapterId,
    },
  });

  await getQueue().add(input.type, { taskId });
  return { taskId, skipped: false };
}
