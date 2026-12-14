import { FlowProducer, Queue } from "bullmq";
import { getRedis } from "./redis";

export const AI_TASKS_QUEUE = "ai-tasks";
export const EXPORTS_QUEUE = "exports";

let queueCached: Queue | null = null;
let flowCached: FlowProducer | null = null;
let exportsQueueCached: Queue | null = null;

export function getExportsQueue(): Queue {
  if (!exportsQueueCached) {
    exportsQueueCached = new Queue(EXPORTS_QUEUE, { connection: getRedis() });
  }
  return exportsQueueCached;
}

export function getQueue(): Queue {
  if (!queueCached) {
    queueCached = new Queue(AI_TASKS_QUEUE, { connection: getRedis() });
  }
  return queueCached;
}

export function getFlowProducer(): FlowProducer {
  if (!flowCached) {
    flowCached = new FlowProducer({ connection: getRedis() });
  }
  return flowCached;
}
