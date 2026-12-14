import IORedis from "ioredis";
import { env } from "./env";

let cached: IORedis | null = null;

/**
 * BullMQ 要求 maxRetriesPerRequest=null（避免命令在重连期间被 retry 后失序）。
 * 我们让 ioredis 在断线时无限重连。
 */
export function getRedis(): IORedis {
  if (!cached) {
    cached = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
    });
    cached.on("error", (e) => {
      console.error("[redis] error:", e.message);
    });
  }
  return cached;
}
