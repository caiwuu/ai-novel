import { FlowProducer, Queue } from "bullmq";
import IORedis from "ioredis";

export const AI_TASKS_QUEUE = "ai-tasks";

let redisCached: IORedis | null = null;
let queueCached: Queue | null = null;
let flowCached: FlowProducer | null = null;

function getRedis(): IORedis {
  if (!redisCached) {
    const url = process.env.REDIS_URL || "redis://localhost:6379";
    redisCached = new IORedis(url, { maxRetriesPerRequest: null });
    redisCached.on("error", (e) => console.error("[api/redis]", e.message));
  }
  return redisCached;
}

export function getApiRedis(): IORedis {
  return getRedis();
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
