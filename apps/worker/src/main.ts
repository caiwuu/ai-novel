import { Worker } from "bullmq";
import { env } from "./env";
import { getRedis } from "./redis";
import { AI_TASKS_QUEUE, EXPORTS_QUEUE } from "./queue";
import { getPrisma } from "./db";
import {
  processAITaskJob,
  type AITaskJobData,
} from "./processors/ai-task.processor";
import {
  processExportJob,
  type ExportJobData,
} from "./processors/export/export.processor";

async function bootstrap() {
  console.log(`[worker] starting…`);
  console.log(`[worker] redis: ${env.REDIS_URL}`);
  console.log(
    `[worker] llm:   baseURL=${env.LLM_BASE_URL}  model=${env.LLM_DEFAULT_MODEL}  mock=${env.LLM_MOCK}`,
  );

  // 探活
  await getPrisma().$queryRaw`SELECT 1`;
  await getRedis().ping();
  console.log("[worker] db & redis ok");

  const aiWorker = new Worker<AITaskJobData>(
    AI_TASKS_QUEUE,
    async (job) => {
      console.log(`[worker] pick job ${job.name} (taskId=${job.data.taskId})`);
      await processAITaskJob(job);
      console.log(`[worker] done job ${job.name}`);
    },
    {
      connection: getRedis(),
      concurrency: env.WORKER_CONCURRENCY,
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 50 },
    },
  );

  // §9 M5 导出 worker（独立 queue + 较低并发，PDF/EPUB 可能较重）
  const exportsWorker = new Worker<ExportJobData>(
    EXPORTS_QUEUE,
    async (job) => {
      console.log(`[exports] pick job (taskId=${job.data.taskId})`);
      await processExportJob(job);
      console.log(`[exports] done (taskId=${job.data.taskId})`);
    },
    {
      connection: getRedis(),
      concurrency: 2,
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 50 },
    },
  );

  aiWorker.on("ready", () => console.log("[worker] ready"));
  aiWorker.on("failed", (job, err) =>
    console.error(`[worker] job ${job?.id} failed:`, err.message),
  );
  exportsWorker.on("ready", () => console.log("[exports] ready"));
  exportsWorker.on("failed", (job, err) =>
    console.error(`[exports] job ${job?.id} failed:`, err.message),
  );

  const shutdown = async () => {
    console.log("[worker] shutting down…");
    await Promise.all([aiWorker.close(), exportsWorker.close()]);
    await getPrisma().$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

bootstrap().catch((e) => {
  console.error("[worker] fatal:", e);
  process.exit(1);
});
