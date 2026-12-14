import { getRedis } from "../redis";
import type { SSEEnvelope, SSEEvent } from "@ai-novel/shared";

/**
 * §16.7.4 SSE 事件发布。
 * - PUBLISH 实时推给在线订阅者
 * - LPUSH + LTRIM 在 Redis LIST 里缓存最近 100 条，断线重连时按 Last-Event-ID 重放
 */
const channel = (taskId: string) => `ai:task:${taskId}`;
const eventListKey = (taskId: string) => `ai:task:events:${taskId}`;

const SEQ_KEY = "ai:task:seq";

export const progressPublisher = {
  async publish(taskId: string, event: SSEEvent): Promise<void> {
    const redis = getRedis();
    const seq = await redis.incr(SEQ_KEY);
    const env: SSEEnvelope = { seq, event };
    const payload = JSON.stringify(env);
    // 同时发到 task 自己的频道 + 父任务频道（如有）的转发器，
    // 但订阅端可以分别订阅 child 和 parent 频道，这里只发到自己的频道。
    await redis.publish(channel(taskId), payload);
    await redis.lpush(eventListKey(taskId), payload);
    await redis.ltrim(eventListKey(taskId), 0, 99);
    await redis.expire(eventListKey(taskId), 600); // 10 min
  },

  /**
   * 转发到父任务通道，让 SSE 订阅父通道的客户端能拿到子任务事件。
   * 这样前端只用建一个 EventSource 监听 parentTaskId 即可。
   */
  async publishToParent(
    parentTaskId: string,
    event: SSEEvent,
  ): Promise<void> {
    const redis = getRedis();
    const seq = await redis.incr(SEQ_KEY);
    const env: SSEEnvelope = { seq, event };
    const payload = JSON.stringify(env);
    await redis.publish(channel(parentTaskId), payload);
    await redis.lpush(eventListKey(parentTaskId), payload);
    await redis.ltrim(eventListKey(parentTaskId), 0, 99);
    await redis.expire(eventListKey(parentTaskId), 600);
  },

  /**
   * 重放：从 LIST 里取出 seq > since 的所有事件。
   * LPUSH 写入是新的在前；这里读回来要按 seq 升序排。
   */
  async replay(taskId: string, sinceSeq: number): Promise<SSEEnvelope[]> {
    const redis = getRedis();
    const all = await redis.lrange(eventListKey(taskId), 0, -1);
    const parsed = all
      .map((s) => JSON.parse(s) as SSEEnvelope)
      .filter((e) => e.seq > sinceSeq)
      .sort((a, b) => a.seq - b.seq);
    return parsed;
  },
};
