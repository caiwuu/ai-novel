import { progressPublisher } from "./progress-publisher";
import { isCancelRequested, TaskCancelledError } from "./cancel-flag";

/**
 * §17.6 / D19 流式 token 节流器。
 *
 * 把 LLM 的细 delta（OpenAI 多是 1-3 字符 / chunk）合并成
 *   "至少 8 字符 或 至少 200 ms"
 * 一批 publish 一次 task_progress。
 *
 * 用法：
 *   const t = createStreamThrottle(taskId);
 *   for await chunk: t.push(chunk)
 *   await t.flush();   // 完成时把残留 buffer 推完
 */
export function createStreamThrottle(
  taskId: string,
  opts: { minChars?: number; minIntervalMs?: number } = {},
) {
  const minChars = opts.minChars ?? 8;
  const minIntervalMs = opts.minIntervalMs ?? 200;

  let buffer = "";
  let accumulated = 0;
  let lastFlushAt = 0;
  let timer: NodeJS.Timeout | null = null;
  let lastSentLen = 0;

  const doSend = async () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (buffer.length === 0) return;
    if (accumulated === lastSentLen) return; // 没新东西
    const delta = buffer;
    buffer = "";
    lastSentLen = accumulated;
    lastFlushAt = Date.now();
    await progressPublisher.publish(taskId, {
      type: "task_progress",
      taskId,
      delta,
      accumulated,
    });
  };

  return {
    async push(chunk: string) {
      if (!chunk) return;
      // 用户取消 → 中断流（isCancelRequested 内部按 1s 节流查 redis）
      if (await isCancelRequested(taskId)) {
        throw new TaskCancelledError(taskId);
      }
      buffer += chunk;
      accumulated += chunk.length;

      const now = Date.now();
      const timeOK = lastFlushAt === 0 || now - lastFlushAt >= minIntervalMs;
      const sizeOK = buffer.length >= minChars;
      if (timeOK && sizeOK) {
        await doSend();
      } else if (!timer) {
        // 还没满阈值 → 排个 timer 兜底，过 minIntervalMs 也强制 flush
        timer = setTimeout(() => {
          void doSend();
        }, minIntervalMs);
      }
    },
    async flush() {
      await doSend();
    },
  };
}
