import type { Job } from "bullmq";
import { aiTaskService } from "../services/ai-task.service";
import { onboardingWriter } from "../services/onboarding-writer";
import { loadOnboardingContext } from "../services/onboarding-context";
import { loadChapterContext } from "../services/chapter-context";
import { chapterWriter } from "../services/chapter-writer";
import { progressPublisher } from "../services/progress-publisher";
import { getPrisma } from "../db";
import {
  PROMPT_BUILDERS,
} from "../prompts/onboarding-builders";
import {
  SCHEMAS,
  type OnboardingTaskType,
  assertRolesCovered,
} from "../prompts/schemas";
import {
  CHAPTER_BUILDERS,
  CHAPTER_SCHEMAS,
  type ChapterTaskType,
} from "../prompts/chapter-builders";
import {
  CONTINUE_BUILDERS,
  ContinueVariantsSchema,
  continueVariantsBuilder,
  type ContinueTaskType,
} from "../prompts/continue-builders";
import {
  ChapterCheckSchema,
  ConsistencyIssuesSchema,
  CharacterConsistencySchema,
  CoreCheckSchema,
  PacingCheckSchema,
  chapterCheckBuilder,
  consistencyCharacterBuilder,
  consistencyWorldRuleBuilder,
  coreCheckBuilder,
  pacingCheckBuilder,
} from "../prompts/analyze-builders";
import {
  loadAllChaptersForWork,
  loadChapterCheckCtx,
  loadConsistencyCharacterCtx,
  loadConsistencyWorldRuleCtx,
  loadCoreCheckCtx,
  loadPacingCheckCtx,
} from "../services/analyze-context";
import {
  writeAnalysisReport,
  writeChapterCheck,
  writeConsistencyIssues,
  writeCharacterArc,
  writeCoreCheck,
  writeForeshadowLost,
  writePacingCheck,
} from "../services/analyze-writer";
import { runAnalyzeFull } from "../services/analyze-orchestrator";
import { ImpactCancelledError, runImpactAnalysis } from "../services/impact-analysis";
import { loadWriteContext } from "../services/write-context";
import { createStreamThrottle } from "../services/stream-throttle";
import { isCancelRequested, TaskCancelledError } from "../services/cancel-flag";
import { applySampling, loadSampling } from "../services/sampling";
import { getLLM, type LLMChatRequest, type LLMChatResult } from "../llm/llm-client";
import { mockLLM } from "../llm/mock";
import { OutputInvalidError, parseAndValidate } from "../llm/parse";
import { estimateCost } from "../llm/cost";
import { env } from "../env";
import { ERROR_CODES, type AIErrorPayload, type ImpactTaskInput } from "@ai-novel/shared";

export interface AITaskJobData {
  taskId: string;
}

const ONBOARDING_TYPES = new Set<string>([
  "onboard_titles",
  "onboard_world_seed",
  "onboard_character_seed",
  "onboard_three_act",
  "onboard_chapter1_outline",
]);

const CHAPTER_TYPES = new Set<string>([
  "chapter_summary",
  "chapter_digest",
  "extract_hooks",
  "suggest_scenes",
]);

const CONTINUE_TYPES = new Set<string>([
  "continue_paragraph",
  "continue_dialog",
  "continue_action",
  "continue_psych",
  "continue_to_end",
]);

// M4：体检 / 一致性
const ANALYZE_LEAF_TYPES = new Set<string>([
  "chapter_check",
  "consistency_character",
  "consistency_world_rule",
  "consistency_foreshadow",
  "pacing_check",
  "core_check",
]);
const ANALYZE_PARENT_TYPES = new Set<string>(["consistency_full", "analyze_full"]);

// M2.5 §19 编辑器内 AI 工具（流式 replace）
const REWRITE_TYPES = new Set<string>([
  "enhance_conflict",
  "add_excitement",
  "tune_pacing",
  "restyle",
  "plant_foreshadow",
  "bubble_rewrite",
]);
const POLISH_TYPES = new Set<string>([
  "polish_full",
  "polish_visual",
  "polish_compress",
  "polish_emotion",
  "polish_ooc",
  "polish_style",
]);
// M2.5 §19 灵感（非流式 JSON）
const INSPIRE_TYPES = new Set<string>([
  "inspire_openings",
  "inspire_event",
  "inspire_villain",
  "inspire_supporting",
  "inspire_punchline",
  "inspire_twist",
  "stuck_suggestions",
]);

export async function processAITaskJob(job: Job<AITaskJobData>): Promise<void> {
  const { taskId } = job.data;
  const prisma = getPrisma();
  const task = await prisma.aITask.findUnique({ where: { id: taskId } });
  if (!task) throw new Error(`AITask ${taskId} not found`);

  // 排队期间被用户取消（DELETE /ai-tasks/:id 写 redis 标记）→ 不执行
  if (await isCancelRequested(taskId)) {
    await aiTaskService.markCancelled(taskId);
    await progressPublisher.publish(taskId, { type: "task_cancelled", taskId });
    return;
  }

  // 父任务 onboard_seed_all：不调 LLM，等所有 children 完成后到这里收尾
  if (task.type === "onboard_seed_all") {
    await aiTaskService.markRunning(taskId);
    await aiTaskService.markSucceeded(taskId, {
      output: { kind: "onboard_seed_all_done" },
      modelUsed: "n/a",
      promptTokens: 0,
      completionTokens: 0,
      costMicroUsd: 0,
      skipQuota: true, // §10.5 父任务不计配额，否则会和子任务重复
    });
    // P3-F3：把所有 onboarding 子任务（onboard_titles / onboard_outlines / onboard_styles 等）
    // 的 cost 聚合回父任务。
    await aiTaskService.aggregateChildrenInto(taskId);
    // 把整个 onboarding 标 succeeded
    const input = task.input as { onboardingId?: string };
    if (input.onboardingId) {
      await onboardingWriter.markGenerationStatus(
        input.onboardingId,
        "succeeded",
      );
    }
    await progressPublisher.publish(taskId, {
      type: "task_succeeded",
      taskId,
      taskType: "onboard_seed_all",
      output: { kind: "onboard_seed_all_done" },
    });
    return;
  }

  // M3：chapter_summary / chapter_digest 走独立分支
  if (CHAPTER_TYPES.has(task.type)) {
    await processChapterTask(task);
    return;
  }

  // M3：continue_* 走流式分支
  if (CONTINUE_TYPES.has(task.type)) {
    await processContinueTask(task);
    return;
  }

  // A.2.2：多版本续写（非流式 JSON，一次 3 个走向）
  if (task.type === "continue_variants") {
    await processContinueVariantsTask(task);
    return;
  }

  // M4：单 leaf 体检 / 一致性
  if (ANALYZE_LEAF_TYPES.has(task.type)) {
    await processAnalyzeLeafTask(task);
    return;
  }

  // M4：父任务 analyze_full / consistency_full
  if (ANALYZE_PARENT_TYPES.has(task.type)) {
    await processAnalyzeParentTask(task);
    return;
  }

  // 改动影响：逐章直读
  if (task.type === "impact_analysis") {
    await processImpactTask(task);
    return;
  }

  // M2.5：rewrite / polish 流式
  if (REWRITE_TYPES.has(task.type) || POLISH_TYPES.has(task.type)) {
    await processRewriteOrPolishTask(task);
    return;
  }

  // M2.5：inspire 非流式 JSON
  if (INSPIRE_TYPES.has(task.type)) {
    await processInspireTask(task);
    return;
  }

  if (!ONBOARDING_TYPES.has(task.type)) {
    const err: AIErrorPayload = {
      code: "INTERNAL_ERROR",
      message: `task type ${task.type} not yet implemented (M2/M3 scope)`,
    };
    await aiTaskService.markFailed(taskId, err);
    throw new Error(err.message);
  }

  const onboardingType = task.type as OnboardingTaskType;
  const input = task.input as { onboardingId: string };

  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, {
    type: "task_started",
    taskId,
    taskType: onboardingType,
  });
  if (task.parentTaskId) {
    await progressPublisher.publishToParent(task.parentTaskId, {
      type: "task_started",
      taskId,
      taskType: onboardingType,
    });
  }

  try {
    const ctx = await loadOnboardingContext(input.onboardingId);
    const builder = PROMPT_BUILDERS[onboardingType];
    const built = applySampling(
      builder.build(ctx),
      await loadSampling(task.userId),
      "creative_json",
    );

    // §16.5 两段式策略：先尝试 json_schema；上游不支持时由 catch 回退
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
      responseFormat:
        built.responseFormatKind === "json_schema"
          ? {
              type: "json_schema",
              name: built.jsonSchemaName!,
              schema: built.jsonSchema!,
            }
          : "text",
    };

    const llmRes = await callLLMWithFallback(llmReq, onboardingType);

    const schema = SCHEMAS[onboardingType].zod as never;
    let parsed = parseAndValidate(llmRes.content, schema);

    // character_seed 需要业务规则二次校验
    if (onboardingType === "onboard_character_seed") {
      try {
        assertRolesCovered(parsed as never);
      } catch (e) {
        throw new OutputInvalidError(
          (e as Error).message,
          { rule: "roles_must_cover_hero_villain_ally" },
          llmRes.content,
        );
      }
    }

    await onboardingWriter.write(input.onboardingId, onboardingType, parsed);
    await aiTaskService.markSucceeded(taskId, {
      output: parsed as unknown,
      modelUsed: llmRes.modelUsed,
      promptTokens: llmRes.promptTokens,
      completionTokens: llmRes.completionTokens,
      costMicroUsd: estimateCost(llmRes),
    });

    await progressPublisher.publish(taskId, {
      type: "task_succeeded",
      taskId,
      taskType: onboardingType,
      output: parsed,
    });

    if (task.parentTaskId) {
      await progressPublisher.publishToParent(task.parentTaskId, {
        type: "task_succeeded",
        taskId,
        taskType: onboardingType,
        output: parsed,
      });
      // 计算父进度
      const completed = await prisma.aITask.count({
        where: { parentTaskId: task.parentTaskId, status: "succeeded" },
      });
      const total = await prisma.aITask.count({
        where: { parentTaskId: task.parentTaskId },
      });
      await aiTaskService.setProgress(
        task.parentTaskId,
        Math.round((completed / total) * 100),
      );
      await progressPublisher.publishToParent(task.parentTaskId, {
        type: "parent_progress",
        parentTaskId: task.parentTaskId,
        completedChildren: completed,
        totalChildren: total,
      });
    }
  } catch (e) {
    const err = serializeError(e);
    await aiTaskService.markFailed(taskId, err);
    await progressPublisher.publish(taskId, {
      type: "task_failed",
      taskId,
      taskType: onboardingType,
      error: err,
    });
    if (task.parentTaskId) {
      await progressPublisher.publishToParent(task.parentTaskId, {
        type: "task_failed",
        taskId,
        taskType: onboardingType,
        error: err,
      });
      // 父任务也直接标 failed（任一子失败 → 父失败）
      const parentErr: AIErrorPayload = {
        code: err.code,
        message: err.message,
        details: { childTaskId: taskId, childTaskType: onboardingType },
      };
      if (await failParentOnce(task.parentTaskId, parentErr)) {
        // 子 job 失败后 BullMQ flow 的父 job 会一直停在 waiting-children，
        // 上面那段"父任务收尾"分支永远不会执行。父级终态事件只能在这里补发，
        // 否则 SSE 不关流、前端停在「正在生成…」没有任何出口。
        await progressPublisher.publish(task.parentTaskId, {
          type: "task_failed",
          taskId: task.parentTaskId,
          taskType: "onboard_seed_all",
          error: parentErr,
        });
      }
      const parentInput = (
        await prisma.aITask.findUnique({ where: { id: task.parentTaskId } })
      )?.input as { onboardingId?: string } | null;
      if (parentInput?.onboardingId) {
        await onboardingWriter.markGenerationStatus(
          parentInput.onboardingId,
          "failed",
          err.message,
        );
      }
    } else {
      // 单独触发的任务（如 regenerate-titles），同步 onboarding 状态
      if (input.onboardingId) {
        await onboardingWriter.markGenerationStatus(
          input.onboardingId,
          "failed",
          err.message,
        );
      }
    }
    throw e;
  }
}

/**
 * §16.5 onboarding 专用的 responseFormat 两段式回退。
 *  1. 第一次：按 builder 给的 responseFormat（json_schema 或 text）调
 *  2. 若上游 4xx 含 unsupported_response_format / invalid_request_error → 回退到 text
 *
 * ⚠ 这里**没有** zod 失败重试（旧注释曾声称有，与实现不符）：调用方 parseAndValidate
 * 一旦抛 OutputInvalidError，onboarding 子任务直接 failed，不会像其它任务那样走
 * runJsonLLMWithRetry 的反馈式重试。所以 onboarding 的 schema 边界要留足余量，
 * 一次校验不过就是用户可见的失败（例：three_act 的 act 字数上限曾卡在 500，
 * 约 1/5 概率越界 → 三幕大纲直接丢失，commit 退化成只建一卷）。
 *
 * 注：DeepSeek 目前对 json_schema 返回 400，实际每次都会走一遍步骤 2 的回退，
 * 也就是说字段名完全由 prompt 约束，jsonSchema 只对支持它的提供商生效。
 */
async function callLLMWithFallback(
  req: LLMChatRequest,
  type: OnboardingTaskType,
): Promise<LLMChatResult> {
  const provider = env.LLM_MOCK ? mockLLM : getLLM();

  // 第 1 次
  try {
    return await provider.chat(req);
  } catch (e) {
    if (isUnsupportedResponseFormat(e) && req.responseFormat !== "text") {
      // 自动回退 text + prompt 内附 schema（schema 已在 system prompt 暗示）
      return provider.chat({ ...req, responseFormat: "text" });
    }
    throw mapLLMError(e);
  }
}

function isUnsupportedResponseFormat(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return (
    msg.includes("response_format") ||
    msg.includes("unsupported") ||
    msg.includes("invalid_request_error")
  );
}

function mapLLMError(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  // 简化版：根据消息关键词判定 code（生产可改用 status code）
  if (msg.includes("timeout") || msg.includes("ETIMEDOUT")) {
    return tagErr(e, ERROR_CODES.AI_LLM_TIMEOUT, "LLM timeout");
  }
  if (msg.includes("ENOTFOUND") || msg.includes("ECONNREFUSED")) {
    return tagErr(e, ERROR_CODES.AI_LLM_NETWORK, "LLM network error");
  }
  if (msg.includes("429") || msg.toLowerCase().includes("rate limit")) {
    return tagErr(e, ERROR_CODES.AI_LLM_RATE_LIMITED, "LLM rate limited");
  }
  if (msg.includes("401") || msg.includes("403") || msg.includes("invalid api key")) {
    return tagErr(e, ERROR_CODES.AI_LLM_AUTH, "LLM auth failed");
  }
  if (msg.toLowerCase().includes("insufficient")) {
    return tagErr(e, ERROR_CODES.AI_LLM_INSUFFICIENT_QUOTA, "LLM quota exhausted");
  }
  return e instanceof Error ? e : new Error(msg);
}

function tagErr(orig: unknown, code: string, message: string): Error {
  const err = new Error(message);
  (err as unknown as { code: string }).code = code;
  (err as unknown as { cause: unknown }).cause = orig;
  return err;
}

/**
 * 抢占式把父任务标 failed：只有它还没进终态时才写入，返回是否抢到。
 * 并行的子任务可能先后失败，父级终态事件只能发一次——SSE 收到第一条就关流了。
 */
async function failParentOnce(
  parentTaskId: string,
  error: AIErrorPayload,
): Promise<boolean> {
  const prisma = getPrisma();
  const r = await prisma.aITask.updateMany({
    where: {
      id: parentTaskId,
      status: { notIn: ["succeeded", "failed", "cancelled"] },
    },
    data: { status: "failed", finishedAt: new Date(), error: error as never },
  });
  if (r.count === 0) return false;
  // onboarding 是 titles ∥ (chapter1 ← three_act ← character_seed ← world_seed) 的链式编排：
  // 链上一环失败，它后面的兄弟任务永远不会入队，会在 AI 历史里留下永久 pending 的孤儿行。
  // running 的不动——那些任务还在跑，会自己写终态。
  await prisma.aITask.updateMany({
    where: { parentTaskId, status: "pending" },
    data: { status: "cancelled", finishedAt: new Date() },
  });
  return true;
}

function serializeError(e: unknown): AIErrorPayload {
  if (e instanceof OutputInvalidError) {
    return {
      code: e.code,
      message: e.message,
      details: { issues: e.issues, rawSample: e.raw.slice(0, 1200) },
    };
  }
  const code =
    (e as { code?: string }).code ??
    (e instanceof Error ? "INTERNAL_ERROR" : "INTERNAL_ERROR");
  const message = e instanceof Error ? e.message : String(e);
  return { code, message };
}

// ============================================================================
// M3：chapter_summary / chapter_digest 处理分支（§17.4.2）
// ============================================================================

async function processChapterTask(task: {
  id: string;
  type: string;
  input: unknown;
}): Promise<void> {
  const taskId = task.id;
  const chapterType = task.type as ChapterTaskType;
  const input = task.input as { chapterId: string };
  const prisma = getPrisma();

  const taskStartedAt = new Date();
  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, {
    type: "task_started",
    taskId,
    taskType: chapterType,
  });

  try {
    const ctx = await loadChapterContext(input.chapterId, {
      // digest / extract_hooks 都需要角色/规则/伏笔上下文
      withRelations: chapterType !== "chapter_summary",
      fullText: chapterType === "suggest_scenes",
    });
    const chapterRow = await prisma.chapter.findUnique({
      where: { id: input.chapterId },
      select: { contentHash: true },
    });
    const contentHashAtStart = chapterRow?.contentHash ?? null;

    const builder = CHAPTER_BUILDERS[chapterType];
    const built = builder.build(ctx);

    // §17/§19 走通用 runJsonLLMWithRetry：第一次 zod 失败时反馈重试一次。
    const schema = CHAPTER_SCHEMAS[chapterType].zod as never;
    const { llmRes, parsed } = await runJsonLLMWithRetry<unknown>(
      built,
      schema,
      chapterType === "chapter_summary"
        ? "上次 summary 格式不达标。用一段散文叙述概括正文实际内容（10-120 字，与正文信息量成比例，禁止编造），仅返回 JSON。"
        : "上次输出字段不全或长度超限。请严格按 system 给出的 schema 字段名 + 长度上下限重写，仅返回 JSON。",
    );

    let written = false;
    if (chapterType === "chapter_summary") {
      written = await chapterWriter.writeSummary(
        input.chapterId,
        parsed as never,
        contentHashAtStart,
        taskStartedAt,
      );
    } else if (chapterType === "chapter_digest") {
      written = await chapterWriter.writeDigest(
        input.chapterId,
        parsed as never,
        contentHashAtStart,
        taskStartedAt,
      );
    }
    // extract_hooks：不写回 chapter 字段，hooks 由前端勾选后入伏笔库

    await aiTaskService.markSucceeded(taskId, {
      output: { ...(parsed as object), written },
      modelUsed: llmRes.modelUsed,
      promptTokens: llmRes.promptTokens,
      completionTokens: llmRes.completionTokens,
      costMicroUsd: estimateCost(llmRes),
    });
    await progressPublisher.publish(taskId, {
      type: "task_succeeded",
      taskId,
      taskType: chapterType,
      output: { ...(parsed as object), written },
    });
  } catch (e) {
    const err = serializeError(e);
    await aiTaskService.markFailed(taskId, err);
    await progressPublisher.publish(taskId, {
      type: "task_failed",
      taskId,
      taskType: chapterType,
      error: err,
    });
    throw e;
  }
}

// ============================================================================
// A.2.2：continue_variants（非流式 JSON，3 个走向候选）
// ============================================================================

async function processContinueVariantsTask(task: {
  id: string;
  type: string;
  input: unknown;
  userId: string;
}): Promise<void> {
  const taskId = task.id;
  const input = task.input as {
    chapterId: string;
    cursorOffset?: number | null;
    hint?: string | null;
  };

  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, {
    type: "task_started",
    taskId,
    taskType: "continue_variants",
  });

  try {
    const context = await loadWriteContext(
      input.chapterId,
      input.cursorOffset ?? undefined,
    );
    const built = applySampling(
      continueVariantsBuilder.build({
        context,
        length: "normal",
        hint: input.hint ?? null,
      }),
      await loadSampling(task.userId),
      "creative_json",
    );
    const { llmRes, parsed } = await runJsonLLMWithRetry<unknown>(
      built,
      ContinueVariantsSchema as never,
      "上次输出不合规：必须恰好 3 个 variants，text 150-250 字且以完整句子收尾。仅返回 JSON。",
    );
    // 模型为了守字数上限，会把最后一句截在半截（实测「裴九娘指尖在袖口里攥紧：」）。
    // 候选是要直接插进正文的，半句话比少一句更糟：退回到最后一个完整句子。
    const out = parsed as { variants: Array<{ direction: string; text: string }> };
    for (const v of out.variants) v.text = trimToSentence(v.text);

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
      taskType: "continue_variants",
      output: parsed as object,
    });
  } catch (e) {
    const err = serializeError(e);
    await aiTaskService.markFailed(taskId, err);
    await progressPublisher.publish(taskId, {
      type: "task_failed",
      taskId,
      taskType: "continue_variants",
      error: err,
    });
    throw e;
  }
}

// ============================================================================
// M3：continue_* 流式分支（§17.6.1）
// ============================================================================

async function processContinueTask(task: {
  id: string;
  type: string;
  input: unknown;
  userId: string;
}): Promise<void> {
  const taskId = task.id;
  const continueType = task.type as ContinueTaskType;
  const input = task.input as {
    chapterId: string;
    cursorOffset?: number | null;
    length?: "short" | "normal" | "long";
    hint?: string | null;
  };

  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, {
    type: "task_started",
    taskId,
    taskType: continueType,
  });

  try {
    const context = await loadWriteContext(
      input.chapterId,
      input.cursorOffset ?? undefined,
      continueType === "continue_to_end" ? { prefixMax: 2600 } : undefined,
    );
    const builder = CONTINUE_BUILDERS[continueType];
    const built = applySampling(
      builder.build({
        context,
        length: input.length ?? "normal",
        hint: input.hint ?? null,
      }),
      await loadSampling(task.userId),
      "creative_text",
    );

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
      // 流式：不带 response_format
    };

    const provider = env.LLM_MOCK ? mockLLM : getLLM();
    const throttle = createStreamThrottle(taskId);
    let llmRes: LLMChatResult;
    try {
      llmRes = await provider.chatStream(llmReq, async (delta) => {
        await throttle.push(delta);
      });
      await throttle.flush();
    } catch (e) {
      if (e instanceof TaskCancelledError) throw e;
      throw mapLLMError(e);
    }

    await aiTaskService.markSucceeded(taskId, {
      output: { text: llmRes.content },
      modelUsed: llmRes.modelUsed,
      promptTokens: llmRes.promptTokens,
      completionTokens: llmRes.completionTokens,
      costMicroUsd: estimateCost(llmRes),
    });
    await progressPublisher.publish(taskId, {
      type: "task_succeeded",
      taskId,
      taskType: continueType,
      output: { text: llmRes.content },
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
      taskType: continueType,
      error: err,
    });
    throw e;
  }
}

// ============================================================================
// M4：单 leaf 体检任务（chapter_check / consistency_* / pacing_check / core_check）
// ============================================================================

async function processAnalyzeLeafTask(task: {
  id: string;
  type: string;
  input: unknown;
  parentTaskId: string | null;
  userId: string;
}): Promise<void> {
  const taskId = task.id;
  const t = task.type as
    | "chapter_check"
    | "consistency_character"
    | "consistency_world_rule"
    | "consistency_foreshadow"
    | "pacing_check"
    | "core_check";
  const prisma = getPrisma();

  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, {
    type: "task_started",
    taskId,
    taskType: t,
  });
  if (task.parentTaskId) {
    await progressPublisher.publishToParent(task.parentTaskId, {
      type: "task_started",
      taskId,
      taskType: t,
    });
  }

  try {
    let outputForUser: unknown = {};

    if (t === "chapter_check") {
      const input = task.input as { chapterId: string };
      const ch = await prisma.chapter.findUnique({
        where: { id: input.chapterId },
        select: { workId: true, contentHash: true },
      });
      if (!ch) throw new Error(`chapter ${input.chapterId} not found`);
      const ctx = await loadChapterCheckCtx(input.chapterId);
      const built = chapterCheckBuilder.build(ctx);
      const { llmRes, parsed } = await runAnalyzeLLM<
        import("../prompts/analyze-builders").ChapterCheckParsed
      >(built, ChapterCheckSchema as never);
      const wr = await writeChapterCheck({
        taskId,
        workId: ch.workId,
        chapterId: input.chapterId,
        contentHashAtStart: ch.contentHash,
        output: parsed,
      });
      outputForUser = { ...parsed, kept: wr.kept, reason: wr.reason };

      await markSucceededWithUsage(taskId, llmRes, outputForUser);
    } else if (t === "consistency_character") {
      const input = task.input as { workId: string; characterId: string };
      const ctx = await loadConsistencyCharacterCtx(input.characterId);
      if (!ctx) {
        outputForUser = { skipped: "character_not_found" };
        await markSucceededWithUsage(taskId, null, outputForUser);
      } else {
        const built = consistencyCharacterBuilder.build(ctx);
        const { llmRes, parsed } = await runAnalyzeLLM<
          import("../prompts/analyze-builders").CharacterConsistencyParsed
        >(built, CharacterConsistencySchema as never);
        await writeCharacterArc({
          characterId: input.characterId,
          arc: parsed.arc,
          asOfChapter: ctx.appearances.at(-1)?.number ?? null,
        });
        await writeConsistencyIssues({
          taskId,
          workId: input.workId,
          scope: "character",
          scopeId: input.characterId,
          output: parsed,
        });
        outputForUser = parsed;
        await markSucceededWithUsage(taskId, llmRes, outputForUser);
      }
    } else if (t === "consistency_world_rule") {
      const input = task.input as { workId: string; entryId: string };
      const ctx = await loadConsistencyWorldRuleCtx(input.entryId);
      if (!ctx) {
        outputForUser = { skipped: "entry_not_found" };
        await markSucceededWithUsage(taskId, null, outputForUser);
      } else {
        const built = consistencyWorldRuleBuilder.build(ctx);
        const { llmRes, parsed } = await runAnalyzeLLM<
          import("../prompts/analyze-builders").ConsistencyIssuesParsed
        >(built, ConsistencyIssuesSchema as never);
        await writeConsistencyIssues({
          taskId,
          workId: input.workId,
          scope: "world_entry",
          scopeId: input.entryId,
          output: parsed,
        });
        outputForUser = parsed;
        await markSucceededWithUsage(taskId, llmRes, outputForUser);
      }
    } else if (t === "consistency_foreshadow") {
      // 纯 SQL，不调 LLM
      const input = task.input as { workId: string };
      const r = await writeForeshadowLost({ taskId, workId: input.workId });
      outputForUser = { created: r.created };
      await markSucceededWithUsage(taskId, null, outputForUser);
    } else if (t === "pacing_check") {
      const input = task.input as { workId: string };
      const ctx = await loadPacingCheckCtx(input.workId);
      const built = pacingCheckBuilder.build(ctx);
      const { llmRes, parsed } = await runAnalyzeLLM<
        import("../prompts/analyze-builders").PacingCheckParsed
      >(built, PacingCheckSchema as never);
      await writePacingCheck({ taskId, workId: input.workId, output: parsed });
      outputForUser = parsed;
      await markSucceededWithUsage(taskId, llmRes, outputForUser);
    } else if (t === "core_check") {
      const input = task.input as { workId: string };
      const ctx = await loadCoreCheckCtx(input.workId);
      const built = coreCheckBuilder.build(ctx);
      const { llmRes, parsed } = await runAnalyzeLLM<
        import("../prompts/analyze-builders").CoreCheckParsed
      >(built, CoreCheckSchema as never);
      await writeCoreCheck({ taskId, workId: input.workId, output: parsed });
      outputForUser = parsed;
      await markSucceededWithUsage(taskId, llmRes, outputForUser);
    }

    await progressPublisher.publish(taskId, {
      type: "task_succeeded",
      taskId,
      taskType: t,
      output: outputForUser,
    });
    if (task.parentTaskId) {
      await progressPublisher.publishToParent(task.parentTaskId, {
        type: "task_succeeded",
        taskId,
        taskType: t,
        output: outputForUser,
      });
      // 父进度：只数 leaf
      const completed = await prisma.aITask.count({
        where: { parentTaskId: task.parentTaskId, status: "succeeded" },
      });
      const total = await prisma.aITask.count({
        where: { parentTaskId: task.parentTaskId },
      });
      await aiTaskService.setProgress(
        task.parentTaskId,
        Math.min(99, Math.round((completed / total) * 100)),
      );
      await progressPublisher.publishToParent(task.parentTaskId, {
        type: "parent_progress",
        parentTaskId: task.parentTaskId,
        completedChildren: completed,
        totalChildren: total,
      });
    }
  } catch (e) {
    const err = serializeError(e);
    await aiTaskService.markFailed(taskId, err);
    await progressPublisher.publish(taskId, {
      type: "task_failed",
      taskId,
      taskType: t,
      error: err,
    });
    if (task.parentTaskId) {
      await progressPublisher.publishToParent(task.parentTaskId, {
        type: "task_failed",
        taskId,
        taskType: t,
        error: err,
      });
    }
    throw e;
  }
}

// ============================================================================
// M4：父任务 analyze_full（编排）
// ============================================================================

async function processAnalyzeParentTask(task: {
  id: string;
  type: string;
  input: unknown;
  userId: string;
}): Promise<void> {
  const taskId = task.id;
  const t = task.type as "analyze_full" | "consistency_full";

  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, {
    type: "task_started",
    taskId,
    taskType: t,
  });

  try {
    if (t === "analyze_full") {
      const input = task.input as { workId: string };
      await runAnalyzeFull({
        parentTaskId: taskId,
        userId: task.userId,
        workId: input.workId,
      });
    } else {
      // consistency_full 复用同 orchestrator，但只跑 consistency_* 子集
      const input = task.input as { workId: string };
      await runAnalyzeFull({
        parentTaskId: taskId,
        userId: task.userId,
        workId: input.workId,
        consistencyOnly: true,
      });
    }

    await aiTaskService.setProgress(taskId, 100);
    await aiTaskService.markSucceeded(taskId, {
      output: { kind: t + "_done" },
      modelUsed: "n/a",
      promptTokens: 0,
      completionTokens: 0,
      costMicroUsd: 0,
      skipQuota: true, // §10.5 父任务不计配额，否则会和子任务重复
    });
    // P3-F3：把所有子任务（chapter_check / consistency_* / pacing_check / core_check 等）
    // 的 token / cost 聚合回父任务，让 AI 历史页能正确显示"这次全本分析花了多少"。
    await aiTaskService.aggregateChildrenInto(taskId);
    await progressPublisher.publish(taskId, {
      type: "task_succeeded",
      taskId,
      taskType: t,
      output: { kind: t + "_done" },
    });
  } catch (e) {
    const err = serializeError(e);
    await aiTaskService.markFailed(taskId, err);
    await progressPublisher.publish(taskId, {
      type: "task_failed",
      taskId,
      taskType: t,
      error: err,
    });
    throw e;
  }
}

// ============================================================================
// 改动影响（逐章直读）
// ============================================================================

async function processImpactTask(task: { id: string; input: unknown }): Promise<void> {
  const taskId = task.id;
  const taskType = "impact_analysis" as const;
  await aiTaskService.markRunning(taskId);
  await progressPublisher.publish(taskId, { type: "task_started", taskId, taskType });
  try {
    const { output, usage } = await runImpactAnalysis(taskId, task.input as ImpactTaskInput);
    await aiTaskService.markSucceeded(taskId, { output, ...usage });
    // 结果可能很大，事件里只报完成，前端按 id 取详情
    await progressPublisher.publish(taskId, { type: "task_succeeded", taskId, taskType, output: { kind: "impact_done" } });
  } catch (e) {
    if (e instanceof ImpactCancelledError) {
      await aiTaskService.markCancelled(taskId);
      await progressPublisher.publish(taskId, { type: "task_cancelled", taskId });
      return;
    }
    const err = serializeError(mapLLMError(e));
    await aiTaskService.markFailed(taskId, err);
    await progressPublisher.publish(taskId, { type: "task_failed", taskId, taskType, error: err });
    throw e;
  }
}

// ============================================================================
// 通用：runJsonLLM —— 给 analyze leaf 复用 callLLMWithFallback 同款逻辑
// ============================================================================

async function runJsonLLM(built: import("../prompts/types").PromptBuildResult): Promise<LLMChatResult> {
  const provider = env.LLM_MOCK ? mockLLM : getLLM();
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
    responseFormat:
      built.responseFormatKind === "json_schema"
        ? {
            type: "json_schema",
            name: built.jsonSchemaName!,
            schema: built.jsonSchema!,
          }
        : "text",
  };
  try {
    return await provider.chat(llmReq);
  } catch (e) {
    if (
      e instanceof Error &&
      (e.message.includes("response_format") ||
        e.message.includes("unsupported") ||
        e.message.includes("invalid_request_error"))
    ) {
      return provider.chat({ ...llmReq, responseFormat: "text" });
    }
    throw mapLLMError(e);
  }
}

/**
 * 通用：调 LLM (JSON) → parse → 失败时 1 次反馈式重试。
 *   重试时把 zod issues 摘要塞回 user，要求模型补齐字段。
 *   retryNote 可以让调用方追加自己的提示（如 M4 体检的 "level+category+title+detail"）。
 *
 * 导出给 M2.5 inspire 等其它 JSON 任务共用。
 */
export async function runJsonLLMWithRetry<T>(
  built: import("../prompts/types").PromptBuildResult,
  schema: never,
  retryNote = "请严格按 system 中给出的字段名/类型再生成一次。仅返回 JSON。",
): Promise<{ llmRes: LLMChatResult; parsed: T }> {
  const llmRes = await runJsonLLM(built);
  try {
    const parsed = parseAndValidate(llmRes.content, schema) as never as T;
    return { llmRes, parsed };
  } catch (e) {
    if (!(e instanceof OutputInvalidError)) throw e;
    const issuesSummary = JSON.stringify(e.issues).slice(0, 800);
    console.warn(
      `[runJsonLLMWithRetry] zod fail, feedback retry once. issues=`,
      issuesSummary,
    );
    const retryBuilt: import("../prompts/types").PromptBuildResult = {
      ...built,
      temperature: Math.max(0.05, (built.temperature ?? 0.2) * 0.5),
      user:
        built.user +
        "\n\n【上一次输出未通过 schema 校验】缺失或类型错误的字段：\n" +
        issuesSummary +
        "\n" +
        retryNote,
    };
    const retryRes = await runJsonLLM(retryBuilt);
    const parsed = parseAndValidate(retryRes.content, schema) as never as T;
    return { llmRes: retryRes, parsed };
  }
}

/**
 * §18.6 体检任务专用：在 runJsonLLMWithRetry 上加 M4 自己的重试提示。
 */
async function runAnalyzeLLM<T>(
  built: import("../prompts/types").PromptBuildResult,
  schema: never,
): Promise<{ llmRes: LLMChatResult; parsed: T }> {
  return runJsonLLMWithRetry<T>(
    built,
    schema,
    "请严格按 system 中给出的字段名/类型再生成一次。每条 issue 必须包含 level + category + title + detail（fix 可选）。仅返回 JSON。",
  );
}

async function markSucceededWithUsage(
  taskId: string,
  llmRes: LLMChatResult | null,
  output: unknown,
): Promise<void> {
  await aiTaskService.markSucceeded(taskId, {
    output: output as object,
    modelUsed: llmRes?.modelUsed ?? "n/a",
    promptTokens: llmRes?.promptTokens ?? 0,
    completionTokens: llmRes?.completionTokens ?? 0,
    costMicroUsd: llmRes ? estimateCost(llmRes) : 0,
  });
}

// ============================================================================
// M2.5 §19 编辑器内 AI 工具 — rewrite / polish / inspire
//   - rewrite / polish:流式输出,见 ./editor-rewrite-polish.ts
//   - inspire:一次性 JSON 候选输出,见 ./editor-inspire.ts
// ============================================================================

async function processRewriteOrPolishTask(task: {
  id: string;
  type: string;
  input: unknown;
  userId: string;
}): Promise<void> {
  const { processEditorRewriteOrPolish } = await import(
    "./editor-rewrite-polish"
  );
  await processEditorRewriteOrPolish(task);
}

async function processInspireTask(task: {
  id: string;
  type: string;
  input: unknown;
  userId: string;
}): Promise<void> {
  const { processEditorInspire } = await import("./editor-inspire");
  await processEditorInspire(task);
}

/**
 * 截掉末尾不完整的半句。句末符号：。！？…（含紧随的收引号）。
 * 找不到任何完整句子时原样返回（宁可半句也不要空）。
 */
export function trimToSentence(text: string): string {
  const t = text.trim();
  if (/[。！？…」』”’）)]$/.test(t)) return t;
  const re = /[。！？…]+[」』”’]?/g;
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) last = m.index + m[0].length;
  return last > t.length * 0.5 ? t.slice(0, last) : t;
}

