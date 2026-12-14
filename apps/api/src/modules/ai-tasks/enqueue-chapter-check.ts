import { ulid } from "ulid";
import type { PrismaService } from "../../prisma/prisma.service";
import { AI_TASKS_QUEUE, getQueue } from "./queue";
import type { QuotaService } from "../quota/quota.service";

/**
 * §18.7 单章 chapter_check 入队 + 增量去重。
 * 同 chapter 当前 contentHash === analyzedHash → 跳过。
 * 同 chapter 已有 pending/queued/running 的 chapter_check → 返回旧 taskId。
 */
export async function enqueueChapterCheck(
  prisma: PrismaService,
  input: { userId: string; chapterId: string },
  /** §10.5 saas 模式必传；single 模式可省略 */
  quota?: QuotaService,
): Promise<{
  taskId: string;
  skipped?: true;
  cachedAt?: string;
}> {
  const ch = await prisma.chapter.findFirst({
    where: { id: input.chapterId, deletedAt: null },
    select: {
      workId: true,
      contentHash: true,
      analyzedHash: true,
      analyzedAt: true,
      work: { select: { userId: true } },
    },
  });
  if (!ch) throw new Error(`CHAPTER_NOT_FOUND: ${input.chapterId}`);
  if (ch.work.userId !== input.userId) throw new Error("FORBIDDEN");

  // 增量：内容没变就直接返回上次结果
  if (ch.analyzedHash && ch.analyzedHash === ch.contentHash) {
    return {
      taskId: "(cached)",
      skipped: true,
      cachedAt: ch.analyzedAt?.toISOString(),
    };
  }

  // 已有进行中任务 → 复用
  const existing = await prisma.aITask.findFirst({
    where: {
      userId: input.userId,
      type: "chapter_check",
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

  if (quota) await quota.assertCanCall(input.userId, "chapter_analysis");

  const taskId = `t_${ulid()}_chk`;
  await prisma.aITask.create({
    data: {
      id: taskId,
      userId: input.userId,
      workId: ch.workId,
      type: "chapter_check",
      category: "chapter_analysis",
      status: "pending",
      input: { chapterId: input.chapterId },
      refKind: "chapter",
      refId: input.chapterId,
    },
  });
  await getQueue().add("chapter_check", { taskId });
  return { taskId };
}
