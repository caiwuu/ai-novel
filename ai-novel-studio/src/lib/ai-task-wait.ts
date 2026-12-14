import { apiAiHistory, ssePathForTask } from "@/lib/api";

export type WaitTaskResult = "succeeded" | "failed" | "cancelled" | "timeout";

/** 连续这么多次连接错误后放弃 SSE，改为轮询任务状态 */
const MAX_SSE_ERRORS = 3;
const POLL_INTERVAL_MS = 4000;

/**
 * 用 SSE 等一个 AI 任务到终态（task_succeeded / task_failed / task_cancelled）。
 * 端点会 replay 历史事件，任务已完成时连上立即返回。
 *
 * 两处必须按 taskId 过滤 / 兜底，否则会把"没跑完"当成"跑完了"：
 *  - 父任务通道里混着**子任务**的终态事件（worker 的 publishToParent 会转发），
 *    不比对 payload 里的 taskId 就会在第一个子任务完成时误判整场编排结束。
 *    服务端关流用的也是同一条判断（sse.controller 的 `env.event.taskId === taskId`）。
 *  - 终态事件可能落在 Redis 重放窗口（100 条 / 10 分钟）之外，此时 EventSource 会
 *    每 3 秒重连一次却永远等不到事件。连续几次连接失败就降级为轮询任务状态。
 */
export function waitForTask(
  taskId: string,
  maxSeconds: number,
): Promise<WaitTaskResult> {
  return new Promise((resolve) => {
    const deadline = Date.now() + maxSeconds * 1000;
    let done = false;
    let sseErrors = 0;
    let source: EventSource | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: WaitTaskResult) => {
      if (done) return;
      done = true;
      clearTimeout(deadlineTimer);
      clearTimeout(pollTimer);
      source?.close();
      source = null;
      resolve(result);
    };

    /** 直接查任务状态；仍在跑或查不到都返回 null */
    const readStatus = async (): Promise<WaitTaskResult | null> => {
      try {
        const { status } = await apiAiHistory.detail(taskId);
        if (
          status === "succeeded" ||
          status === "failed" ||
          status === "cancelled"
        ) {
          return status;
        }
      } catch {
        // 查不到就当仍在跑，交给下一轮或超时
      }
      return null;
    };

    const poll = async () => {
      if (done) return;
      const status = await readStatus();
      if (status) return finish(status);
      if (Date.now() >= deadline) return finish("timeout");
      pollTimer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
    };

    deadlineTimer = setTimeout(() => {
      void readStatus().then((status) => finish(status ?? "timeout"));
    }, maxSeconds * 1000);

    const onTerminal =
      (result: Exclude<WaitTaskResult, "timeout">) => (ev: Event) => {
        if (!isOwnEvent((ev as MessageEvent<unknown>).data, taskId)) return;
        finish(result);
      };

    source = new EventSource(ssePathForTask(taskId), { withCredentials: true });
    source.addEventListener("task_succeeded", onTerminal("succeeded"));
    source.addEventListener("task_failed", onTerminal("failed"));
    source.addEventListener("task_cancelled", onTerminal("cancelled"));
    source.onerror = () => {
      if (done) return;
      sseErrors += 1;
      // CLOSED = 浏览器已彻底放弃；CONNECTING 时它还会自己重试，给它几次机会
      if (
        source?.readyState === EventSource.CLOSED ||
        sseErrors >= MAX_SSE_ERRORS
      ) {
        source?.close();
        source = null;
        void poll();
      }
    };
  });
}

/** 事件类型走 `event:` 名下发，taskId 只在 payload 里 */
function isOwnEvent(raw: unknown, taskId: string): boolean {
  if (typeof raw !== "string") return false;
  try {
    return (JSON.parse(raw) as { taskId?: unknown }).taskId === taskId;
  } catch {
    return false;
  }
}
