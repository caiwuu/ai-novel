/**
 * §19.5 inspire_* 处理器（非流式 JSON + 反馈式重试）。
 *
 * 流程：
 *   1. markRunning + task_started SSE
 *   2. 装 InspireContext
 *   3. 选 builder → prompt + zod schema
 *   4. runJsonLLMWithRetry：调 LLM → parse → 失败重试一次
 *   5. markSucceeded + task_succeeded(SSE, output=JSON)
 *
 * 没有 task_progress（前端 popover 显示 "生成中..."，task_succeeded 出来再渲染候选）。
 */
import { aiTaskService } from "../services/ai-task.service";
import { progressPublisher } from "../services/progress-publisher";
import { loadInspireContext } from "../services/inspire-context";
import { estimateCost } from "../llm/cost";
import { runJsonLLMWithRetry } from "./ai-task.processor";
import { applySampling, loadSampling } from "../services/sampling";
import {
  INSPIRE_BUILDERS,
  type InspireTaskType,
} from "../prompts/inspire-builders";
import { ERROR_CODES, type AITaskType, type AIErrorPayload } from "@ai-novel/shared";

interface EditorInspireInput {
  chapterId: string;
  hint?: string | null;
}

export async function processEditorInspire(task: {
  id: string;
  type: string;
  input: unknown;
  userId: string;
}): Promise<void> {
  const taskId = task.id;
  const taskType = task.type as AITaskType;
  const input = task.input as EditorInspireInput;

  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, {
    type: "task_started",
    taskId,
    taskType,
  });

  try {
    const ctx = await loadInspireContext(input.chapterId);
    const builder = INSPIRE_BUILDERS[task.type as InspireTaskType];
    const { prompt, schema } = builder.build({
      context: ctx,
      hint: input.hint ?? null,
    });

    const { llmRes, parsed } = await runJsonLLMWithRetry<unknown>(
      applySampling(prompt, await loadSampling(task.userId), "creative_json"),
      schema as never,
      "请严格按 schema 字段名 / 数组长度 / enum 值再生成一次。仅返回 JSON。",
    );

    await aiTaskService.markSucceeded(taskId, {
      output: parsed as object,
      modelUsed: llmRes.modelUsed,
      promptTokens: llmRes.promptTokens,
      completionTokens: llmRes.completionTokens,
      costMicroUsd: estimateCost(llmRes),
    });
    await progressPublisher.publish(taskId, {
      type: "task_succeeded",
      taskId,
      taskType,
      output: parsed,
    });
  } catch (e) {
    const err = serializeError(e);
    await aiTaskService.markFailed(taskId, err);
    await progressPublisher.publish(taskId, {
      type: "task_failed",
      taskId,
      taskType,
      error: err,
    });
    throw e;
  }
}

function serializeError(e: unknown): AIErrorPayload {
  let code = (e as { code?: string }).code ?? "INTERNAL_ERROR";
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("OutputInvalidError")) code = ERROR_CODES.AI_OUTPUT_INVALID;
  return {
    code,
    message: msg,
    details: (e as { issues?: unknown }).issues
      ? { issues: (e as { issues?: unknown }).issues }
      : undefined,
  };
}
