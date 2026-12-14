/**
 * §19 paragraph_rewrite + polish 处理器（流式 replace）。
 *
 * 共用：
 *   - 调 `loadRewriteContext` 装载选区上下文
 *   - 调对应 builder 出 system + user
 *   - chatStream + createStreamThrottle（与 continue_* 同款）
 *   - SSE event：task_started / task_progress(delta, accumulated) / task_succeeded({ text, origLength, newLength })
 *
 * 区别：
 *   - rewrite_*：缺 selection → 兜底取光标段落
 *   - polish_*：缺 selection → 兜底取整章（截 SELECTION_MAX）
 */
import { aiTaskService } from "../services/ai-task.service";
import { progressPublisher } from "../services/progress-publisher";
import { getPrisma } from "../db";
import { loadRewriteContext } from "../services/rewrite-context";
import { createStreamThrottle } from "../services/stream-throttle";
import { TaskCancelledError } from "../services/cancel-flag";
import { applySampling, loadSampling } from "../services/sampling";
import { recordPlantedForeshadow } from "../services/foreshadow-writer";
import { getLLM, type LLMChatRequest, type LLMChatResult } from "../llm/llm-client";
import { mockLLM } from "../llm/mock";
import { estimateCost } from "../llm/cost";
import { env } from "../env";
import {
  REWRITE_BUILDERS,
  type RewriteTaskType,
} from "../prompts/rewrite-builders";
import {
  POLISH_BUILDERS,
  type PolishTaskType,
} from "../prompts/polish-builders";
import {
  ERROR_CODES,
  type AITaskType,
  type AIErrorPayload,
  type RewriteOutput,
} from "@ai-novel/shared";

const REWRITE_TYPES = new Set<string>([
  "enhance_conflict",
  "add_excitement",
  "tune_pacing",
  "restyle",
  "plant_foreshadow",
  "bubble_rewrite",
]);

interface EditorTaskInput {
  chapterId: string;
  cursorOffset: number | null;
  selection: { from: number; to: number } | null;
  length?: "short" | "normal" | "long";
  hint?: string | null;
}

export async function processEditorRewriteOrPolish(task: {
  id: string;
  type: string;
  input: unknown;
  userId: string;
}): Promise<void> {
  const taskId = task.id;
  const taskType = task.type as AITaskType;
  const input = task.input as EditorTaskInput;
  const isRewrite = REWRITE_TYPES.has(task.type);

  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, {
    type: "task_started",
    taskId,
    taskType,
  });

  try {
    // 1) 装载上下文
    const ctx = await loadRewriteContext(input.chapterId, {
      selection: input.selection ?? (input.cursorOffset != null
        ? { from: input.cursorOffset, to: input.cursorOffset }
        : null),
      fallback: isRewrite ? "paragraph" : "fullChapter",
    });

    // 2) 出 prompt
    const builder = isRewrite
      ? REWRITE_BUILDERS[task.type as RewriteTaskType]
      : POLISH_BUILDERS[task.type as PolishTaskType];
    const built = applySampling(
      builder.build({
        context: ctx,
        hint: input.hint ?? null,
      }),
      await loadSampling(task.userId),
      "creative_text",
    );

    // 3) 流式调用
    const llmReq: LLMChatRequest = {
      messages: [
        { role: "system", content: built.system },
        { role: "user", content: built.user },
      ],
      temperature: built.temperature,
      maxTokens: built.maxTokens,
      topP: built.topP,
      frequencyPenalty: built.frequencyPenalty,
      presencePenalty: built.presencePenalty,
    };
    const provider = env.LLM_MOCK ? mockLLM : getLLM();
    const throttle = createStreamThrottle(taskId);
    // 越界守卫：模型常把选区「后文」接着写出来（实测增强冲突把紧跟选区的两句原文也输出了），
    // 前端按选区替换后正文就重复了。改写是流式直接进编辑器的，事后裁剪来不及，
    // 所以在流上判断：一旦输出里出现后文开头那几个字，就只保留之前的部分并掐断。
    const guard = createOverrunGuard(ctx.selection.after);
    const abort = new AbortController();
    let llmRes: LLMChatResult;
    try {
      llmRes = await provider.chatStream({ ...llmReq, signal: abort.signal }, async (delta) => {
        const piece = guard.push(delta);
        if (piece) await throttle.push(piece);
        if (guard.overrun) abort.abort();
      });
    } catch (e) {
      if (e instanceof TaskCancelledError) throw e;
      if (!guard.overrun) throw mapLLMError(e);
      // 我们自己掐断的流：不是错误。用量拿不到，按已产出长度估一个下限
      llmRes = { content: guard.text, promptTokens: 0, completionTokens: guard.text.length, modelUsed: env.LLM_DEFAULT_MODEL, finishReason: "overrun_trimmed" };
    }
    const tail = guard.finish();
    if (tail) await throttle.push(tail);
    await throttle.flush();
    llmRes = { ...llmRes, content: guard.text };

    const out: RewriteOutput = {
      text: llmRes.content,
      origLength: ctx.selection.text.length,
      newLength: llmRes.content.length,
    };

    // 「埋下伏笔」改完正文还得把伏笔登记进库，否则作者以为埋了、系统不知道，
    // 伏笔丢失检测也追不到它。命名失败不影响改写结果本身。
    if (taskType === "plant_foreshadow" && input.chapterId) {
      const planted = await recordPlantedForeshadow({
        userId: task.userId,
        chapterId: input.chapterId,
        originalText: ctx.selection.text,
        rewrittenText: llmRes.content,
      }).catch(() => null);
      if (planted) out.plantedForeshadow = planted;
    }

    await aiTaskService.markSucceeded(taskId, {
      output: out,
      modelUsed: llmRes.modelUsed,
      promptTokens: llmRes.promptTokens,
      completionTokens: llmRes.completionTokens,
      costMicroUsd: estimateCost(llmRes),
    });
    await progressPublisher.publish(taskId, {
      type: "task_succeeded",
      taskId,
      taskType,
      output: out,
    });
  } catch (e) {
    // 用户取消：终态 cancelled，不算失败也不触发 BullMQ 重试
    if (e instanceof TaskCancelledError) {
      await aiTaskService.markCancelled(taskId);
      await progressPublisher.publish(taskId, { type: "task_cancelled", taskId });
      return;
    }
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
  const code = (e as { code?: string }).code ?? "INTERNAL_ERROR";
  const message = e instanceof Error ? e.message : String(e);
  return { code, message };
}

function mapLLMError(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("timeout") || msg.includes("ETIMEDOUT")) {
    return tag(e, ERROR_CODES.AI_LLM_TIMEOUT, "LLM timeout");
  }
  if (msg.includes("ENOTFOUND") || msg.includes("ECONNREFUSED")) {
    return tag(e, ERROR_CODES.AI_LLM_NETWORK, "LLM network");
  }
  if (msg.includes("429") || msg.toLowerCase().includes("rate limit")) {
    return tag(e, ERROR_CODES.AI_LLM_RATE_LIMITED, "LLM rate limited");
  }
  if (msg.includes("401") || msg.includes("403")) {
    return tag(e, ERROR_CODES.AI_LLM_AUTH, "LLM auth");
  }
  return e instanceof Error ? e : new Error(msg);
}

function tag(orig: unknown, code: string, message: string): Error {
  const err = new Error(message);
  (err as unknown as { code: string }).code = code;
  (err as unknown as { cause: unknown }).cause = orig;
  return err;
}

/**
 * 流式越界检测。marker = 后文开头 10 个非空白字符（够独特，不会误伤）。
 * 末尾始终扣住 marker.length-1 个字符不往外推：这样 marker 的前半截永远不会先流进编辑器。
 */
export function createOverrunGuard(after: string) {
  const marker = (after ?? "").replace(/^\s+/, "").slice(0, 10);
  const active = marker.length >= 6;
  const hold = active ? marker.length - 1 : 0;
  let acc = "";
  let emitted = 0;
  let cut = -1;
  return {
    get overrun() {
      return cut >= 0;
    },
    /** 最终正文（越界时已裁掉后文部分） */
    get text() {
      return (cut >= 0 ? acc.slice(0, cut) : acc).replace(/\s+$/, "");
    },
    /** 喂入 delta，返回此刻可以安全推给前端的增量 */
    push(delta: string): string {
      if (cut >= 0) return "";
      acc += delta;
      if (active) {
        const idx = acc.indexOf(marker);
        if (idx >= 0) {
          cut = idx;
          const safe = acc.slice(0, idx).replace(/\s+$/, "");
          const out = safe.slice(emitted);
          emitted = Math.max(emitted, safe.length);
          return out;
        }
      }
      // 末尾的空白也扣住：如果接下来就是越界的后文，这些换行不该先进编辑器
      const trimmedLen = acc.replace(/\s+$/, "").length;
      const safeEnd = Math.max(emitted, Math.min(acc.length - hold, trimmedLen));
      const out = acc.slice(emitted, safeEnd);
      emitted = safeEnd;
      return out;
    },
    /** 流结束：把扣住的尾巴放出去 */
    finish(): string {
      const final = this.text;
      const out = final.slice(emitted);
      emitted = final.length;
      return out;
    },
  };
}

