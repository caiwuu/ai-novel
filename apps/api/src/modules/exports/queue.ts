/**
 * §9 M5 导出任务专用队列。
 *
 * 不复用 ai-tasks queue 的原因：
 *   - 导出无 LLM 调用，不需要走 streaming 通道；
 *   - 出错语义不同（文件不可写 ≠ LLM 调用失败）；
 *   - worker 端处理函数完全独立（puppeteer / archiver / epub-gen）。
 */
import { Queue } from "bullmq";
import { getApiRedis } from "../ai-tasks/queue";

export const EXPORTS_QUEUE = "exports";

let cached: Queue | null = null;

export function getExportsQueue(): Queue {
  if (!cached) {
    cached = new Queue(EXPORTS_QUEUE, { connection: getApiRedis() });
  }
  return cached;
}
