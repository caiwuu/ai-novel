import {
  Controller,
  Delete,
  Get,
  Headers,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import IORedis from "ioredis";
import { PrismaService } from "../../prisma/prisma.service";
import { getTenant } from "../../common/tenant-context";
import type { SSEEnvelope } from "@ai-novel/shared";
import { getApiRedis } from "./queue";

interface OnboardingChildren {
  parentTaskId: string;
  childIds: string[];
  finalStatus: "pending" | "running" | "succeeded" | "failed" | "cancelled";
}

@Controller()
export class AiTasksController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * §16.8.2 SSE 流：把父任务 + 5 子任务的事件实时推给前端。
   * URL: GET /api/v1/onboarding/:id/stream?taskId=<parentTaskId>
   */
  @Get("onboarding/:id/stream")
  async stream(
    @Req() req: Request,
    @Res() res: Response,
    @Param("id") onboardingId: string,
    @Query("taskId") taskId: string | undefined,
    @Headers("last-event-id") lastEventId: string | undefined,
  ) {
    const { userId } = getTenant(req);

    // 定位 parentTaskId：优先 query，否则取最新的父任务
    const parentTaskId =
      taskId ??
      (
        await this.prisma.aITask.findFirst({
          where: {
            userId,
            type: "onboard_seed_all",
            refKind: "onboarding",
            refId: onboardingId,
          },
          orderBy: { createdAt: "desc" },
          select: { id: true },
        })
      )?.id;

    if (!parentTaskId) {
      throw new NotFoundException({
        code: "AI_TASK_NOT_FOUND",
        message: "未找到该 onboarding 的生成任务",
      });
    }

    // 校验所有权
    const parent = await this.prisma.aITask.findUnique({
      where: { id: parentTaskId },
    });
    if (!parent || parent.userId !== userId) {
      throw new NotFoundException({
        code: "AI_TASK_NOT_FOUND",
        message: "任务不存在",
      });
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const sendEnvelope = (env: SSEEnvelope) => {
      res.write(`id: ${env.seq}\n`);
      res.write(`event: ${env.event.type}\n`);
      res.write(`data: ${JSON.stringify(env.event)}\n\n`);
    };

    // 1. 重放：从 Redis LIST 取 seq > sinceSeq 的事件
    const sinceSeq = lastEventId ? Number(lastEventId) || 0 : 0;
    const replay = await replayEvents(parentTaskId, sinceSeq);
    for (const env of replay) sendEnvelope(env);

    // 2. 订阅 redis pub/sub
    const sub = new IORedis(
      process.env.REDIS_URL || "redis://localhost:6379",
      { maxRetriesPerRequest: null },
    );
    const channel = `ai:task:${parentTaskId}`;
    await sub.subscribe(channel);
    sub.on("message", (_ch, payload) => {
      try {
        const env = JSON.parse(payload) as SSEEnvelope;
        sendEnvelope(env);
        if (
          env.event.type === "task_succeeded" &&
          env.event.taskId === parentTaskId
        ) {
          // 父任务成功：关闭流
          finish();
        } else if (
          env.event.type === "task_failed" &&
          env.event.taskId === parentTaskId
        ) {
          finish();
        } else if (
          env.event.type === "task_cancelled" &&
          env.event.taskId === parentTaskId
        ) {
          finish();
        }
      } catch (e) {
        console.error("[sse] bad payload", e);
      }
    });

    // 心跳：每 25s 注释行，防代理掐线
    const heartbeat = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        finish();
      }
    }, 25_000);

    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      sub.disconnect();
      try {
        res.end();
      } catch {
        /* ignore */
      }
    };
    req.on("close", finish);
    res.on("close", finish);

    // 3. 进入流时如果父任务已 finalize，立刻发完关流
    if (
      parent.status === "succeeded" ||
      parent.status === "failed" ||
      parent.status === "cancelled"
    ) {
      // 不立即 finish，给重放机会发完
      setTimeout(finish, 500);
    }
  }

  /**
   * §17.6 task-level SSE — 编辑器段落级 continue_* 流。
   * 与 onboarding stream 同协议，但只订阅单任务。
   */
  @Get("ai-tasks/:id/stream")
  async streamTask(
    @Req() req: Request,
    @Res() res: Response,
    @Param("id") taskId: string,
    @Headers("last-event-id") lastEventId: string | undefined,
  ) {
    const { userId } = getTenant(req);
    const task = await this.prisma.aITask.findUnique({ where: { id: taskId } });
    if (!task || task.userId !== userId) {
      throw new NotFoundException({
        code: "AI_TASK_NOT_FOUND",
        message: "任务不存在",
      });
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const sendEnvelope = (env: SSEEnvelope) => {
      res.write(`id: ${env.seq}\n`);
      res.write(`event: ${env.event.type}\n`);
      res.write(`data: ${JSON.stringify(env.event)}\n\n`);
    };

    const sinceSeq = lastEventId ? Number(lastEventId) || 0 : 0;
    const replay = await replayEvents(taskId, sinceSeq);
    for (const env of replay) sendEnvelope(env);

    const sub = new IORedis(
      process.env.REDIS_URL || "redis://localhost:6379",
      { maxRetriesPerRequest: null },
    );
    const channel = `ai:task:${taskId}`;
    await sub.subscribe(channel);

    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      sub.disconnect();
      try {
        res.end();
      } catch {
        /* ignore */
      }
    };

    sub.on("message", (_ch, payload) => {
      try {
        const env = JSON.parse(payload) as SSEEnvelope;
        sendEnvelope(env);
        if (
          (env.event.type === "task_succeeded" ||
            env.event.type === "task_failed" ||
            env.event.type === "task_cancelled") &&
          env.event.taskId === taskId
        ) {
          finish();
        }
      } catch (e) {
        console.error("[sse-task] bad payload", e);
      }
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        finish();
      }
    }, 25_000);

    req.on("close", finish);
    res.on("close", finish);

    if (
      task.status === "succeeded" ||
      task.status === "failed" ||
      task.status === "cancelled"
    ) {
      setTimeout(finish, 500);
    }
  }

  /** §16.8.5 取消任务（含父任务级联） */
  @Delete("ai-tasks/:id")
  async cancel(@Req() req: Request, @Param("id") taskId: string) {
    const { userId } = getTenant(req);
    const task = await this.prisma.aITask.findUnique({ where: { id: taskId } });
    if (!task || task.userId !== userId) {
      throw new NotFoundException({
        code: "AI_TASK_NOT_FOUND",
        message: "任务不存在",
      });
    }
    if (
      task.status === "succeeded" ||
      task.status === "failed" ||
      task.status === "cancelled"
    ) {
      return { status: "already_finished" };
    }

    const redis = getApiRedis();
    await redis.set(`ai:cancel:${taskId}`, "1", "EX", 300);

    // 如果是父任务：所有未完成子任务也设 flag
    if (task.type === "onboard_seed_all") {
      const children = await this.prisma.aITask.findMany({
        where: {
          parentTaskId: taskId,
          status: { in: ["pending", "running"] },
        },
        select: { id: true },
      });
      await Promise.all(
        children.map((c) =>
          redis.set(`ai:cancel:${c.id}`, "1", "EX", 300),
        ),
      );
    }
    return { status: "cancelling" };
  }
}

async function replayEvents(
  taskId: string,
  sinceSeq: number,
): Promise<SSEEnvelope[]> {
  const redis = getApiRedis();
  const all = await redis.lrange(`ai:task:events:${taskId}`, 0, -1);
  return all
    .map((s) => JSON.parse(s) as SSEEnvelope)
    .filter((e) => e.seq > sinceSeq)
    .sort((a, b) => a.seq - b.seq);
}
