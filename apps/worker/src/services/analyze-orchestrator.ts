import { createHash } from "node:crypto";
/**
 * §18.6 父任务 analyze_full 编排：
 *   1. 拉全书章节
 *   2. 给"缺 digest"的章节同步生成 digest（chapter_digest 任务）—— 不并行，避免 LLM rate limit
 *   3. 给"contentHash !== analyzedHash"的章节生成 chapter_check（map）
 *   4. 选 8 个主要角色 → consistency_character
 *   5. 选 6 条 pinned/rule 类型条目 → consistency_world_rule
 *   6. consistency_foreshadow 走 SQL 不调 LLM
 *   7. pacing_check + core_check
 *   8. 汇总成 AnalysisReportPayload，写 AnalysisReport
 *
 * 所有子任务以 AITask 行存在（parentTaskId = parent），并使用同进程同步执行
 * 而不是经过 queue 再回 worker —— 简化 Flow，事务性更强。
 *
 * `consistencyOnly`：只跑 4-6 + 跳过 pacing/core 与 chapter_check，不写 AnalysisReport。
 */
import { ulid } from "ulid";
import { getPrisma } from "../db";
import { aiTaskService } from "./ai-task.service";
import { progressPublisher } from "./progress-publisher";
import { loadChapterContext } from "./chapter-context";
import { chapterWriter } from "./chapter-writer";
import {
  loadChapterCheckCtx,
  loadConsistencyCharacterCtx,
  loadConsistencyWorldRuleCtx,
  loadCoreCheckCtx,
  loadTimelineCheckCtx,
  loadPacingCheckCtx,
} from "./analyze-context";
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
  timelineCheckBuilder,
  pacingCheckBuilder,
} from "../prompts/analyze-builders";
import {
  CHAPTER_BUILDERS,
  CHAPTER_SCHEMAS,
  type ChapterPromptContext,
} from "../prompts/chapter-builders";
import type { ChapterDigestOutput } from "@ai-novel/shared";
import type { LLMChatResult } from "../llm/llm-client";
import { estimateCost } from "../llm/cost";
import { runJsonLLMWithRetry } from "../processors/ai-task.processor";
import {
  writeAnalysisReport,
  writeChapterCheck,
  writeConsistencyIssues,
  writeCharacterArc,
  writeCoreCheck,
  writeForeshadowLost,
  writePacingCheck,
} from "./analyze-writer";
import type {
  AnalysisMetric,
  AnalysisReportPayload,
  ChapterCheckOutput,
  CoreCheckOutput,
  PacingCheckOutput,
} from "@ai-novel/shared";

/**
 * 同一阶段内的叶子任务互不依赖（各写各的章 / 角色 / 规则），并发跑。
 * 之前逐个串行：14 章作品一次全文体检 ~29 次调用、203 秒。
 * 4 路与 WORKER_CONCURRENCY 默认值一致，对网关限流友好。
 */
const LEAF_CONCURRENCY = 4;
/** 少于这么多字的章不做 digest / 单章体检（空章、刚建的草稿） */
const MIN_CHECK_CHARS = 50;

/** 与 api 端 chapters.service.hashPlainText 同算法：sha256 前 16 位 */
function hashPlainText(plain: string): string {
  return createHash("sha256").update(plain).digest("hex").slice(0, 16);
}
async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

const CHAR_CAP = 8;
const RULE_CAP = 6;
/**
 * pacing_check 要找连续 ≥3 章低谷、core_check 要看字段跨章漂移，章数太少两者都无意义。
 * buildReport 也要引用它来解释"为什么这项没测"。
 */
const PACING_CORE_MIN_CHAPTERS = 3;

/**
 * 阅读顺序 = (volume.order, chapter.order)；`Chapter.order` 是卷内序号，
 * 单独按它跨卷排会把各卷交错。与 analyze-context / write-context 同口径。
 */
const READING_ORDER_ASC = [
  { volume: { order: "asc" as const } },
  { order: "asc" as const },
];

export async function runAnalyzeFull(args: {
  parentTaskId: string;
  userId: string;
  workId: string;
  consistencyOnly?: boolean;
}): Promise<void> {
  const { parentTaskId, userId, workId, consistencyOnly = false } = args;
  const prisma = getPrisma();

  // ---- 0) 父任务自我状态 ----
  await aiTaskService.setProgress(parentTaskId, 1);

  // ---- 1) 拉全书章节 ----
  const chapters = await prisma.chapter.findMany({
    where: { workId, deletedAt: null },
    orderBy: READING_ORDER_ASC,
    select: {
      id: true,
      number: true,
      title: true,
      digest: true,
      digestHash: true,
      contentHash: true,
      analyzedHash: true,
      plainText: true,
    },
  });

  // ---- 1.5) 补 contentHash ----
  // 不经编辑器保存的正文（seed 灌入、早期数据）没有 contentHash。下面的 digest 过期判断
  // 依赖它，缺了就永远判不出过期：实测演示作品重写正文后，13 章 digest 仍是旧稿内容，
  // 全书体检对着一本不存在的书报了几十条问题。这里按与 api 相同的算法补上。
  for (const c of chapters) {
    if (c.contentHash == null && c.plainText) {
      c.contentHash = hashPlainText(c.plainText);
      await prisma.chapter.update({ where: { id: c.id }, data: { contentHash: c.contentHash } });
    }
  }

  // 空章 / 草稿（< 50 字）没有可体检的内容：跳过，并收掉它们身上的旧问题
  // （否则 0 字的第 14 章会因为「本章目标没兑现」挂一条高优先级问题）
  const tooShort = chapters.filter((c) => (c.plainText ?? "").trim().length < MIN_CHECK_CHARS);
  if (tooShort.length) {
    await prisma.consistencyIssue.updateMany({
      where: { workId, scope: "chapter", scopeId: { in: tooShort.map((c) => c.id) }, resolvedAt: null },
      data: { resolvedAt: new Date(), resolvedBy: "ai_rerun" },
    });
    // 内容清空过的章，旧 digest 描述的是已不存在的正文，留着会被右栏 / 搜索读到
    await prisma.chapter.updateMany({
      where: { id: { in: tooShort.map((c) => c.id) }, digest: { not: null } },
      data: { digest: null, digestHash: null },
    });
  }
  const checkable = new Set(chapters.filter((c) => !tooShort.includes(c)).map((c) => c.id));

  if (chapters.length === 0) {
    // 空书也允许，写个空 report
    if (!consistencyOnly) {
      await writeAnalysisReport({
        workId,
        payload: emptyReport(workId),
      });
    }
    return;
  }

  // ---- 2) 缺 digest 或 digest 过期(hash 不匹配)→ 同步补 ----
  // 之前只判 !c.digest,导致用户重写正文后旧 digest 永远残留 → chapter_check 拿到错误 digest
  // 误报。这里同时把 digestHash 与 contentHash 不一致的也归入。
  // digestHash 为空也算过期：旧数据从没记录过 digest 对应哪一版正文
  const missingDigest = chapters.filter(
    (c) => checkable.has(c.id) && (!c.digest || c.digestHash !== c.contentHash),
  );
  await runPool(missingDigest, LEAF_CONCURRENCY, async (c) => {
    try {
      await runChildLLM(parentTaskId, userId, "chapter_digest", { chapterId: c.id }, async () => {
        const ctx = await loadChapterContext(c.id, { withRelations: true });
        const built = CHAPTER_BUILDERS.chapter_digest.build(ctx as ChapterPromptContext);
        const { llmRes, parsed } = await runJsonLLMWithRetry<ChapterDigestOutput>(
          built,
          CHAPTER_SCHEMAS.chapter_digest.zod as never,
          "上次 digest 字段不全或长度超限。请严格按 system 给出的字段名 + 长度上下限重写，仅返回 JSON。",
        );
        const ch = await prisma.chapter.findUnique({
          where: { id: c.id },
          select: { contentHash: true },
        });
        await chapterWriter.writeDigest(
          c.id,
          parsed,
          ch?.contentHash ?? null,
          new Date(),
        );
        return { llmRes, output: parsed };
      });
    } catch (e) {
      // 单章 digest 失败不阻塞，但记录
      console.warn(`[orch] chapter_digest failed for ${c.id}:`, (e as Error).message);
    }
  });

  // 重新拉 digest（可能刚写入）
  const chaptersFresh = await prisma.chapter.findMany({
    where: { workId, deletedAt: null },
    orderBy: READING_ORDER_ASC,
    select: {
      id: true,
      number: true,
      title: true,
      digest: true,
      digestHash: true,
      contentHash: true,
      analyzedHash: true,
    },
  });

  await aiTaskService.setProgress(parentTaskId, 15);

  // ---- 3) chapter_check 增量（仅 hash 变化的） ----
  if (!consistencyOnly) {
    const needCheck = chaptersFresh.filter(
      (c) => checkable.has(c.id) && (!c.analyzedHash || c.analyzedHash !== c.contentHash),
    );
    await runPool(needCheck, LEAF_CONCURRENCY, async (c) => {
      try {
        await runChildLLM(parentTaskId, userId, "chapter_check", { chapterId: c.id }, async () => {
          const ctx = await loadChapterCheckCtx(c.id);
          const built = chapterCheckBuilder.build(ctx);
          const { llmRes, parsed } = await runJsonLLMWithRetry<ChapterCheckOutput>(
            built,
            ChapterCheckSchema as never,
            "上次输出未通过 schema。每条 issue 必须含 level + category + title + detail（fix 可选）；conflictScore 为 0-10 的数值，excitementCount 为 0-20 的整数。仅返回 JSON。",
          );
          const fresh = await prisma.chapter.findUnique({
            where: { id: c.id },
            select: { contentHash: true, workId: true },
          });
          if (!fresh) return { llmRes, output: parsed };
          await writeChapterCheck({
            taskId: parentTaskId, // 子任务 id 也行；统一记成 parent 方便溯源
            workId: fresh.workId,
            chapterId: c.id,
            contentHashAtStart: fresh.contentHash,
            output: parsed,
          });
          return { llmRes, output: parsed };
        });
      } catch (e) {
        console.warn(`[orch] chapter_check failed for ${c.id}:`, (e as Error).message);
      }
    });
  }

  await aiTaskService.setProgress(parentTaskId, 40);

  // ---- 4) consistency_character (8 cap) ----
  // 角色重要度大致：hero, heroine, villain 优先，其次 ally / mystery / other
  // Prisma 不直接支持 enum-like 排序，这里全拉再 JS 排序（人少没成本）
  const allChars = await prisma.character.findMany({
    where: { workId },
    select: { id: true, roleType: true, name: true },
  });
  const ROLE_ORDER: Record<string, number> = {
    hero: 0,
    heroine: 1,
    villain: 2,
    ally: 3,
    mystery: 4,
    other: 5,
  };
  const charsTop = allChars
    .sort(
      (a, b) =>
        (ROLE_ORDER[a.roleType] ?? 9) - (ROLE_ORDER[b.roleType] ?? 9) ||
        a.name.localeCompare(b.name),
    )
    .slice(0, CHAR_CAP)
    .map((c) => ({ id: c.id }));
  await runPool(charsTop, LEAF_CONCURRENCY, async (ch) => {
    try {
      await runChildLLM(
        parentTaskId,
        userId,
        "consistency_character",
        { workId, characterId: ch.id },
        async () => {
          const ctx = await loadConsistencyCharacterCtx(ch.id);
          if (!ctx) return { llmRes: null, output: { skipped: true } };
          const built = consistencyCharacterBuilder.build(ctx);
          const { llmRes, parsed } =
            await runJsonLLMWithRetry<import("../prompts/analyze-builders").CharacterConsistencyParsed>(
              built,
              CharacterConsistencySchema as never,
              "上次输出未通过 schema。issues 数组每条必须含 level + category + title + detail（可以是空数组）；arc 含 stage / progress / currentEmotion / recentChange。仅返回 JSON。",
            );
          await writeCharacterArc({
            characterId: ch.id,
            arc: parsed.arc,
            asOfChapter: ctx.appearances.at(-1)?.number ?? null,
          });
          await writeConsistencyIssues({
            taskId: parentTaskId,
            workId,
            scope: "character",
            scopeId: ch.id,
            output: parsed,
          });
          return { llmRes, output: parsed };
        },
      );
    } catch (e) {
      console.warn(`[orch] consistency_character ${ch.id} failed:`, (e as Error).message);
    }
  });

  await aiTaskService.setProgress(parentTaskId, 60);

  // ---- 5) consistency_world_rule (6 cap，pinned 优先) ----
  const rulesTop = await prisma.worldEntry.findMany({
    where: { workId, category: { in: ["rule", "power", "geo", "race", "history"] } },
    orderBy: [{ pinned: "desc" }, { title: "asc" }],
    take: RULE_CAP,
    select: { id: true },
  });
  await runPool(rulesTop, LEAF_CONCURRENCY, async (r) => {
    try {
      await runChildLLM(
        parentTaskId,
        userId,
        "consistency_world_rule",
        { workId, entryId: r.id },
        async () => {
          const ctx = await loadConsistencyWorldRuleCtx(r.id);
          if (!ctx) return { llmRes: null, output: { skipped: true } };
          const built = consistencyWorldRuleBuilder.build(ctx);
          const { llmRes, parsed } =
            await runJsonLLMWithRetry<import("../prompts/analyze-builders").ConsistencyIssuesParsed>(
              built,
              ConsistencyIssuesSchema as never,
              "上次输出未通过 schema。issues 数组每条必须含 level + category + title + detail；可以是空数组。仅返回 JSON。",
            );
          await writeConsistencyIssues({
            taskId: parentTaskId,
            workId,
            scope: "world_entry",
            scopeId: r.id,
            output: parsed,
          });
          return { llmRes, output: parsed };
        },
      );
    } catch (e) {
      console.warn(`[orch] consistency_world_rule ${r.id} failed:`, (e as Error).message);
    }
  });

  // ---- 6) consistency_foreshadow（无 LLM）----
  const forLost = await runChildNoLLM(
    parentTaskId,
    userId,
    "consistency_foreshadow",
    { workId },
    async () => {
      const r = await writeForeshadowLost({ taskId: parentTaskId, workId });
      return { created: r.created };
    },
  );

  await aiTaskService.setProgress(parentTaskId, 75);

  // ---- 7) pacing_check + core_check ----
  // P1-F2 §18.6 单章/双章作品跳过（见 PACING_CORE_MIN_CHAPTERS）
  let pacing: PacingCheckOutput | null = null;
  let core: CoreCheckOutput | null = null;
  if (!consistencyOnly && chaptersFresh.length >= PACING_CORE_MIN_CHAPTERS) {
    // P1-F2 §18.6 改用反馈式重试，schema 失败时给一次纠错重写机会
    try {
      const r = await runChildLLM(
        parentTaskId,
        userId,
        "pacing_check",
        { workId },
        async () => {
          const ctx = await loadPacingCheckCtx(workId);
          const built = pacingCheckBuilder.build(ctx);
          const { llmRes, parsed } = await runJsonLLMWithRetry<PacingCheckOutput>(
            built,
            PacingCheckSchema as never,
            "上次输出未通过 schema。每个 lows 段必须含 startChapter/endChapter/suggestion(15-200 字)；points 必须每章 chapter+label+score。仅返回 JSON。",
          );
          await writePacingCheck({ taskId: parentTaskId, workId, output: parsed });
          return { llmRes, output: parsed };
        },
      );
      pacing = r as unknown as PacingCheckOutput;
    } catch (e) {
      console.warn(`[orch] pacing_check failed:`, (e as Error).message);
    }
    try {
      const r = await runChildLLM(
        parentTaskId,
        userId,
        "core_check",
        { workId },
        async () => {
          const ctx = await loadCoreCheckCtx(workId);
          const built = coreCheckBuilder.build(ctx);
          const { llmRes, parsed } = await runJsonLLMWithRetry<CoreCheckOutput>(
            built,
            CoreCheckSchema as never,
            "上次输出未通过 schema。drifted 每条必须含 field/severity/why(20-300 字)/chapterRefs(数组)；score 0-100。仅返回 JSON。",
          );
          await writeCoreCheck({ taskId: parentTaskId, workId, output: parsed });
          return { llmRes, output: parsed };
        },
      );
      core = r as unknown as CoreCheckOutput;
    } catch (e) {
      console.warn(`[orch] core_check failed:`, (e as Error).message);
    }
  }

  // ---- 7.5) timeline_check ----
  // 时间与地点是**场级**属性，场景层之前根本做不了这件事。
  // 只有真的分过场（场数 > 章数）才值得跑：全书每章一场时这些标注基本都是空的，
  // 模型只能看到一串"未标"，纯烧钱。
  const sceneCount = await prisma.scene.count({
    where: { workId, chapter: { deletedAt: null } },
  });
  if (sceneCount > chaptersFresh.length) {
    try {
      await runChildLLM(
        parentTaskId,
        userId,
        "timeline_check",
        { workId },
        async () => {
          const ctx = await loadTimelineCheckCtx(workId);
          if (!ctx) return { llmRes: null, output: { skipped: true } };
          const built = timelineCheckBuilder.build(ctx);
          const { llmRes, parsed } =
            await runJsonLLMWithRetry<import("../prompts/analyze-builders").ConsistencyIssuesParsed>(
              built,
              ConsistencyIssuesSchema as never,
              "上次输出未通过 schema。issues 每条必须含 level + category + title + detail；可以是空数组。仅返回 JSON。",
            );
          await writeConsistencyIssues({
            taskId: parentTaskId,
            workId,
            scope: "timeline",
            scopeId: workId,
            output: parsed,
          });
          return { llmRes, output: parsed };
        },
      );
    } catch (e) {
      console.warn(`[orch] timeline_check failed:`, (e as Error).message);
    }
  }

  await aiTaskService.setProgress(parentTaskId, 95);

  // ---- 8) 汇总 AnalysisReport ----
  if (!consistencyOnly) {
    const payload = await buildReport({
      workId,
      pacing,
      core,
      forLost: (forLost as { created: number } | null)?.created ?? 0,
    });
    await writeAnalysisReport({ workId, payload });
  }
}

// ============================================================================
// child task 包装
//   - 创建 AITask 行（parentTaskId = parent；status pending → running → succeeded/failed）
//   - 不进 BullMQ queue，直接同进程同步执行
//   - 触发 SSE publishToParent 进度
// ============================================================================

async function runChildLLM(
  parentTaskId: string,
  userId: string,
  type: import("@ai-novel/shared").AITaskType,
  input: object,
  body: () => Promise<{ llmRes: LLMChatResult | null; output: unknown }>,
): Promise<unknown> {
  const prisma = getPrisma();
  const taskId = `t_${ulid()}_${type.slice(0, 4)}`;
  // workId：input 直接带的优先，chapterId 的话回查
  const inputWithIds = input as { workId?: string; chapterId?: string };
  let workId: string | null = inputWithIds.workId ?? null;
  if (!workId && inputWithIds.chapterId) {
    const ch = await prisma.chapter.findUnique({
      where: { id: inputWithIds.chapterId },
      select: { workId: true },
    });
    workId = ch?.workId ?? null;
  }
  await prisma.aITask.create({
    data: {
      id: taskId,
      userId,
      workId,
      type,
      category: typeToCategory(type),
      status: "running",
      input: input as object,
      parentTaskId,
      refKind: type === "chapter_check" ? "chapter" : "work",
      refId: inputWithIds.chapterId ?? inputWithIds.workId ?? "",
    },
  });
  await progressPublisher.publishToParent(parentTaskId, {
    type: "task_started",
    taskId,
    taskType: type,
  });
  try {
    const r = await body();
    if (r.llmRes) {
      await aiTaskService.markSucceeded(taskId, {
        output: r.output as object,
        modelUsed: r.llmRes.modelUsed,
        promptTokens: r.llmRes.promptTokens,
        completionTokens: r.llmRes.completionTokens,
        costMicroUsd: estimateCost(r.llmRes),
      });
    } else {
      await aiTaskService.markSucceeded(taskId, {
        output: r.output as object,
        modelUsed: "n/a",
        promptTokens: 0,
        completionTokens: 0,
        costMicroUsd: 0,
      });
    }
    await progressPublisher.publishToParent(parentTaskId, {
      type: "task_succeeded",
      taskId,
      taskType: type,
      output: r.output,
    });
    return r.output;
  } catch (e) {
    const code = (e as { code?: string }).code ?? "INTERNAL_ERROR";
    const msg = e instanceof Error ? e.message : String(e);
    await aiTaskService.markFailed(taskId, { code, message: msg });
    await progressPublisher.publishToParent(parentTaskId, {
      type: "task_failed",
      taskId,
      taskType: type,
      error: { code, message: msg },
    });
    throw e;
  }
}

async function runChildNoLLM(
  parentTaskId: string,
  userId: string,
  type: import("@ai-novel/shared").AITaskType,
  input: object,
  body: () => Promise<unknown>,
): Promise<unknown> {
  return runChildLLM(parentTaskId, userId, type, input, async () => ({
    llmRes: null,
    output: await body(),
  }));
}

function typeToCategory(type: string): string {
  if (type.startsWith("chapter_")) return "chapter_analysis";
  if (type.startsWith("consistency_")) return "consistency";
  if (type === "pacing_check" || type === "core_check") return "work_analysis";
  if (type === "chapter_digest") return "chapter_digest";
  return "work_analysis";
}

// ============================================================================
// 报告汇总
// ============================================================================

async function buildReport(args: {
  workId: string;
  pacing: PacingCheckOutput | null;
  core: CoreCheckOutput | null;
  forLost: number;
}): Promise<AnalysisReportPayload> {
  const prisma = getPrisma();
  const [chapters, issues, charActivity, charNames, prevReport] = await Promise.all([
    prisma.chapter.findMany({
      where: { workId: args.workId, deletedAt: null },
      select: {
        wordCount: true,
        digest: true,
        excitementCount: true,
        conflictScore: true,
        pacingLabel: true,
        dialogRatio: true,
      },
    }),
    prisma.consistencyIssue.findMany({
      where: { workId: args.workId, resolvedAt: null },
      select: { level: true },
    }),
    prisma.characterAppearance.groupBy({
      by: ["characterId"],
      where: { chapter: { workId: args.workId, deletedAt: null } },
      _sum: { count: true },
    }),
    prisma.character.findMany({
      where: { workId: args.workId },
      select: { id: true, name: true },
    }),
    // P2-F4 §18.7 拉上一次报告的 metrics 当 baseline；
    //   首次报告（无前序）继续 fallback 到固定 baseline，避免 baseline 永远等于 current
    prisma.analysisReport.findFirst({
      where: { workId: args.workId },
      orderBy: { generatedAt: "desc" },
      select: { payload: true },
    }),
  ]);

  // 伏笔回收率：dropped 是作者主动放弃的，不该算进分母拉低分数
  const foreshadowRows = await prisma.foreshadow.groupBy({
    by: ["status"],
    where: { workId: args.workId },
    _count: { _all: true },
  });
  const foreshadowStats = foreshadowRows.reduce(
    (acc, r) => {
      if (r.status === "dropped") return acc;
      acc.total += r._count._all;
      if (r.status === "resolved") acc.resolved += r._count._all;
      return acc;
    },
    { total: 0, resolved: 0 },
  );

  // baseline lookup helper：按 metric.name 从 prevReport.payload.metrics 里找
  const prevMetrics = ((prevReport?.payload as { metrics?: AnalysisMetric[] } | null)?.metrics ??
    []) as AnalysisMetric[];
  const prevByName = new Map(prevMetrics.map((m) => [m.name, m] as const));
  /** current 为 null 时 betterThanBaseline 无意义，统一置 false，前端也不会渲染方向。 */
  function metricOf(
    name: AnalysisMetric["name"],
    current: number | null,
    fallbackBaseline: number,
    unit: AnalysisMetric["unit"],
    unmeasuredReason: string,
    /**
     * 越高越好？对话占比这类指标高低都可能是问题，不能一律 `current >= baseline`。
     * 传 null 表示没有"好方向"，展示端只显示变化不判好坏。
     */
    higherIsBetter: boolean | null = true,
  ): AnalysisMetric {
    const prev = prevByName.get(name);
    const hasPrev = typeof prev?.current === "number";
    const baseline = hasPrev ? (prev.current as number) : fallbackBaseline;
    // baseline 来自"这本书上一次体检"或"写死的经验值"，都不是同类均值。
    // 如实标出来，展示端才不会写成「vs 同类均值」。
    const baselineSource = hasPrev
      ? ("previous_report" as const)
      : ("initial_default" as const);
    if (current == null) {
      return {
        name,
        current: null,
        baseline,
        betterThanBaseline: false,
        unit,
        unmeasuredReason,
        baselineSource,
        higherIsBetter,
      };
    }
    const better =
      higherIsBetter == null
        ? false
        : higherIsBetter
          ? current >= baseline
          : current <= baseline;
    return {
      name,
      current,
      baseline,
      betterThanBaseline: better,
      unit,
      baselineSource,
      higherIsBetter,
    };
  }

  const totalWords = chapters.reduce((s, c) => s + c.wordCount, 0);
  const digestCovered = chapters.filter((c) => c.digest).length;
  const totalAppear = charActivity.reduce(
    (s, a) => s + (a._sum.count ?? 0),
    0,
  );
  const nameById = new Map(charNames.map((c) => [c.id, c.name] as const));
  // groupBy 不保证顺序，展示端只取前几名，所以这里就按出场次数排好
  const characterActivity = charActivity
    .map((a) => ({
      characterId: a.characterId,
      name: nameById.get(a.characterId) ?? null,
      appearances: a._sum.count ?? 0,
      share: totalAppear > 0 ? (a._sum.count ?? 0) / totalAppear : 0,
    }))
    .sort((a, b) => b.appearances - a.appearances)
    .slice(0, 12);

  // 没有任何章节跑过 chapter_check 时，avg([]) 会给出 0——那是"没测"不是"很差"
  const conflictSamples = chapters
    .map((c) => c.conflictScore)
    .filter((n): n is number => n != null);
  const excitementSamples = chapters
    .map((c) => c.excitementCount)
    .filter((n): n is number => n != null);

  const issuesSummary = {
    high: issues.filter((i) => i.level === "high").length,
    mid: issues.filter((i) => i.level === "mid").length,
    low: issues.filter((i) => i.level === "low").length,
  };

  // 综合分。
  //
  // 旧算法是 `85 - 总扣分`，扣分不除以篇幅，于是书越长越必然归零：
  // 25 章 66 条问题扣 162 分，直接夹到 0，修掉 20 条中等问题还是 0。
  // 一个既不反映现状、也不响应改进的数字，作者看两次就不看了。
  //
  // 改成**按章密度**算：关心的是"平均每章几个问题"，这个量不随篇幅膨胀。
  // 扣分封顶 60，保证再糟也有 40 分的底——0 分传达不了任何信息，
  // 而"40 分"和"55 分"之间的差别是作者能感知、也能靠修稿推动的。
  const issuePenalty =
    issuesSummary.high * 8 + issuesSummary.mid * 3 + issuesSummary.low * 1;
  const penaltyPerChapter = issuePenalty / Math.max(1, chapters.length);
  // 系数 8：每章 1 个中等问题（密度 3）扣 24 分 → 76 分，符合"有瑕疵但健康"的直觉
  const issueScore = 100 - Math.min(60, penaltyPerChapter * 8);
  // 内核保真单独占 25% 权重。没跑 core_check 时不参与，避免短篇凭空掉分
  const overall = clamp0100(
    Math.round(args.core ? issueScore * 0.75 + args.core.score * 0.25 : issueScore),
  );

  const pacingScore = args.pacing
    ? Math.round(
        args.pacing.points.reduce((s, p) => s + p.score, 0) /
          Math.max(1, args.pacing.points.length),
      )
    : null;

  const NEED_CHAPTER_CHECK = "尚未运行章节体检";
  const NEED_3_CHAPTERS = `需至少 ${PACING_CORE_MIN_CHAPTERS} 章`;

  const dialogSamples = chapters
    .map((c) => c.dialogRatio)
    .filter((n): n is number => n != null);

  const metrics: AnalysisMetric[] = [
    metricOf(
      "冲突密度",
      conflictSamples.length ? round1(avg(conflictSamples)) : null,
      6.0,
      "score",
      NEED_CHAPTER_CHECK,
    ),
    metricOf(
      "爽点频率",
      excitementSamples.length ? round1(avg(excitementSamples)) : null,
      2.0,
      "count_per_chapter",
      NEED_CHAPTER_CHECK,
    ),
    metricOf("节奏均衡", pacingScore, 65, "score", NEED_3_CHAPTERS),
    metricOf("内核保真", args.core?.score ?? null, 80, "score", NEED_3_CHAPTERS),
    // 对话占比由代码精确统计，没有"越高越好"一说：太低像剧本梗概，太高像聊天记录
    metricOf(
      "对话占比",
      dialogSamples.length ? round1(avg(dialogSamples) * 100) : null,
      35,
      "percent",
      NEED_CHAPTER_CHECK,
      null,
    ),
    // 伏笔回收率：纯 SQL 可算，是长篇最该盯的指标之一，此前 name 在类型里但无人产出
    metricOf(
      "伏笔回收率",
      foreshadowStats.total > 0
        ? Math.round((foreshadowStats.resolved / foreshadowStats.total) * 100)
        : null,
      70,
      "percent",
      "本作品还没有登记任何伏笔",
    ),
  ];

  return {
    workId: args.workId,
    generatedAt: new Date().toISOString(),
    basis: {
      chapters: chapters.length,
      words: totalWords,
      digestCovered,
    },
    overallScore: overall,
    metrics,
    pacing: args.pacing ?? { points: [], lows: [] },
    characterActivity,
    issuesSummary,
  };
}

function emptyReport(workId: string): AnalysisReportPayload {
  return {
    workId,
    generatedAt: new Date().toISOString(),
    basis: { chapters: 0, words: 0, digestCovered: 0 },
    overallScore: 0,
    metrics: [],
    pacing: { points: [], lows: [] },
    characterActivity: [],
    issuesSummary: { high: 0, mid: 0, low: 0 },
  };
}

function avg(xs: number[]): number {
  if (xs.length === 0) return 0;
  return xs.reduce((s, x) => s + x, 0) / xs.length;
}
function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
function clamp0100(n: number): number {
  return Math.max(0, Math.min(100, n));
}
