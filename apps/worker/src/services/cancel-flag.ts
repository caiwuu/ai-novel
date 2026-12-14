import { getRedis } from "../redis";

/**
 * 消费 API 端 DELETE /ai-tasks/:id 写入的取消标记（`ai:cancel:{taskId}`，TTL 300s）。
 *
 * 两个消费点：
 *   1. processAITaskJob 入口 —— 排队中被取消的任务不再执行
 *   2. stream-throttle 每次 push —— 流式任务中途中断（省 token）
 *
 * Redis GET 按 taskId 节流到 1s 一次，流式高频 push 不会打爆 redis。
 */
const CHECK_INTERVAL_MS = 1000;
const lastCheck = new Map<string, { at: number; cancelled: boolean }>();

export async function isCancelRequested(taskId: string): Promise<boolean> {
  const now = Date.now();
  const cached = lastCheck.get(taskId);
  if (cached && now - cached.at < CHECK_INTERVAL_MS) return cached.cancelled;
  const v = await getRedis().get(`ai:cancel:${taskId}`);
  const cancelled = v != null;
  lastCheck.set(taskId, { at: now, cancelled });
  // 终态后清缓存，避免 Map 无限增长
  if (cancelled) setTimeout(() => lastCheck.delete(taskId), 60_000).unref?.();
  return cancelled;
}

/** 流式过程中检测到取消时抛出；processor 捕获后走 markCancelled 而非 markFailed */
export class TaskCancelledError extends Error {
  constructor(readonly taskId: string) {
    super(`task ${taskId} cancelled by user`);
    this.name = "TaskCancelledError";
  }
}
