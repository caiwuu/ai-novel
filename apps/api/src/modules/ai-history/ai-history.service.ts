import { Injectable, NotFoundException } from "@nestjs/common";
import { ulid } from "ulid";
import { PrismaService } from "../../prisma/prisma.service";
import { cursorFilter, decodeCursor, encodeCursor } from "../../common/cursor";
import { QuotaService } from "../quota/quota.service";
import { getApiRedis, getQueue } from "../ai-tasks/queue";
import {
  EXCLUDE_ORCHESTRATION_PARENTS,
  isParentType,
} from "./parent-task-types";
import {
  type AITaskType,
  ERROR_CODES,
  type AITaskHistoryDetail,
  type AITaskHistoryItem,
  type AITaskHistoryQuery,
  type AITaskHistoryStats,
  type AITaskStatus,
  type CursorPage,
  type RerunAITaskResponse,
} from "@ai-novel/shared";

const TASK_TYPE_TITLE_MAP: Record<string, string> = {
  // continue
  continue_paragraph: "续写段落",
  continue_dialog: "续写对话",
  continue_action: "续写动作",
  continue_psych: "续写心理",
  continue_to_end: "续写到章末",
  continue_variants: "多版本续写",
  // rewrite
  enhance_conflict: "增强冲突",
  add_excitement: "加爽点",
  tune_pacing: "调节奏",
  restyle: "改写风格",
  plant_foreshadow: "埋伏笔",
  bubble_rewrite: "自由改写",
  // polish
  polish_full: "整体润色",
  polish_visual: "加强画面感",
  polish_compress: "压缩水分",
  polish_emotion: "强化情绪",
  polish_ooc: "修 OOC",
  polish_style: "统一风格",
  // inspire
  inspire_openings: "灵感·5 个开头",
  inspire_event: "灵感·突发事件",
  inspire_villain: "灵感·反派出招",
  inspire_supporting: "灵感·配角加戏",
  inspire_punchline: "灵感·神来一笔",
  inspire_twist: "灵感·剧情反转",
  stuck_suggestions: "卡住了 · 建议",
  // chapter analysis
  chapter_check: "章节体检",
  chapter_summary: "生成章节梗概",
  chapter_digest: "生成章节摘要",
  extract_hooks: "提取本章伏笔",
  suggest_scenes: "AI 建议分场",
  timeline_check: "时间线检查",
  // work analysis
  core_check: "故事内核体检",
  consistency_full: "一致性全检",
  consistency_character: "角色一致性",
  consistency_world_rule: "规则一致性",
  consistency_foreshadow: "伏笔一致性",
  pacing_check: "节奏体检",
  analyze_full: "全文体检",
  impact_analysis: "改动影响",
  // onboarding
  onboard_titles: "生成候选标题",
  onboard_chapter1_outline: "生成首章大纲",
  onboard_world_seed: "生成世界规则",
  onboard_character_seed: "生成角色卡",
  onboard_three_act: "生成三幕结构",
  onboard_seed_all: "AI 生成创建引导",
  // tools
  tool_inspire_seeds: "灵感生成器",
  tool_outline_gen: "大纲生成器",
  tool_world_batch: "设定生成器",
  tool_character_batch: "角色生成器",
  tool_core_suggest: "AI 起草故事内核",
  // 每个 AITaskType 都要有中文名：之前新加的类型漏了，历史页直接显示 tool_inspire_seeds
} satisfies Record<AITaskType, string>;

const HIDDEN_KEY = (userId: string) => `ai:history:hidden:${userId}`;
const HIDDEN_TTL_SEC = 90 * 24 * 3600;

@Injectable()
export class AiHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quota: QuotaService,
  ) {}

  // -------------------------------------------------------------------------
  // GET /users/me/ai-tasks
  // -------------------------------------------------------------------------
  async list(
    userId: string,
    q: AITaskHistoryQuery,
  ): Promise<CursorPage<AITaskHistoryItem>> {
    const limit = Math.min(Math.max(q.limit ?? 30, 1), 100);
    const where: Record<string, unknown> = { userId };
    if (q.category) where.category = q.category;
    if (q.type) where.type = q.type;
    if (q.status) where.status = q.status;
    if (q.workId) where.workId = q.workId;
    if (q.parentOnly) where.parentTaskId = null;
    if (q.since) where.createdAt = { ...(where.createdAt as object | undefined), gte: new Date(q.since) };
    if (q.until)
      where.createdAt = { ...(where.createdAt as object | undefined), lt: new Date(q.until) };
    const cursor = decodeCursor(q.cursor);
    if (cursor) where.OR = cursorFilter(cursor);

    // hidden ids
    const hiddenIds = q.includeHidden ? [] : await this.getHiddenIds(userId);
    if (hiddenIds.length > 0) where.NOT = { id: { in: hiddenIds } };

    const tasks = await this.prisma.aITask.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = tasks.length > limit;
    const slice = hasMore ? tasks.slice(0, limit) : tasks;
    const nextCursor = hasMore ? encodeCursor(slice[slice.length - 1]) : null;

    // 一次性拉相关 work / chapter
    const workIds = Array.from(
      new Set(slice.map((t) => t.workId).filter((v): v is string => !!v)),
    );
    const works = workIds.length
      ? await this.prisma.work.findMany({
          where: { id: { in: workIds } },
          select: { id: true, title: true, coverColor: true },
        })
      : [];
    const workMap = new Map(works.map((w) => [w.id, w]));

    const chapterIds = Array.from(
      new Set(
        slice
          .map((t) => extractChapterId(t.input as Record<string, unknown> | null, t.refKind, t.refId))
          .filter((v): v is string => !!v),
      ),
    );
    const chapters = chapterIds.length
      ? await this.prisma.chapter.findMany({
          where: { id: { in: chapterIds } },
          select: { id: true, number: true, title: true },
        })
      : [];
    const chapterMap = new Map(chapters.map((c) => [c.id, c]));

    // 父任务的子任务计数
    const parentIds = slice.filter((t) => isParentType(t.type)).map((t) => t.id);
    const childrenCounts: Record<string, number> = {};
    if (parentIds.length) {
      const grouped = await this.prisma.aITask.groupBy({
        by: ["parentTaskId"],
        where: { parentTaskId: { in: parentIds } },
        _count: { _all: true },
      });
      for (const g of grouped) {
        if (g.parentTaskId) childrenCounts[g.parentTaskId] = g._count._all;
      }
    }

    const items = slice.map((t) =>
      mapTaskToHistoryItem(t, {
        workMap,
        chapterMap,
        childrenCounts,
      }),
    );
    return { items, nextCursor };
  }

  // -------------------------------------------------------------------------
  // GET /users/me/ai-tasks/:id
  // -------------------------------------------------------------------------
  async detail(userId: string, taskId: string): Promise<AITaskHistoryDetail> {
    const t = await this.prisma.aITask.findFirst({
      where: { id: taskId, userId },
    });
    if (!t) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.AI_TASK_NOT_FOUND, message: "任务不存在" },
      });
    }
    const workMap = new Map<string, { id: string; title: string; coverColor: string }>();
    if (t.workId) {
      const w = await this.prisma.work.findUnique({
        where: { id: t.workId },
        select: { id: true, title: true, coverColor: true },
      });
      if (w) workMap.set(w.id, w);
    }
    const chapterId = extractChapterId(
      t.input as Record<string, unknown> | null,
      t.refKind,
      t.refId,
    );
    const chapterMap = new Map<string, { id: string; number: number; title: string }>();
    if (chapterId) {
      const c = await this.prisma.chapter.findUnique({
        where: { id: chapterId },
        select: { id: true, number: true, title: true },
      });
      if (c) chapterMap.set(c.id, c);
    }
    let childrenCount = 0;
    if (isParentType(t.type)) {
      childrenCount = await this.prisma.aITask.count({
        where: { parentTaskId: t.id },
      });
    }
    const base = mapTaskToHistoryItem(t, {
      workMap,
      chapterMap,
      childrenCounts: { [t.id]: childrenCount },
    });
    return {
      ...base,
      input: t.input,
      output: t.output,
      error: t.error,
    };
  }

  // -------------------------------------------------------------------------
  // GET /users/me/ai-tasks/stats
  // -------------------------------------------------------------------------
  async stats(userId: string): Promise<AITaskHistoryStats> {
    const now = new Date();
    const todayStart = startOfDayUtc8(now);
    const monthStart = startOfMonthUtc8(now);
    const hiddenIds = await this.getHiddenIds(userId);
    // 编排父任务的 token/成本是子任务的聚合副本，计入用量会翻倍（见 parent-task-types.ts）
    const baseWhere: Record<string, unknown> = {
      userId,
      ...EXCLUDE_ORCHESTRATION_PARENTS,
    };
    if (hiddenIds.length) baseWhere.NOT = { id: { in: hiddenIds } };

    // 今日
    const todayCount = await this.prisma.aITask.count({
      where: {
        ...baseWhere,
        createdAt: { gte: todayStart },
        status: { in: ["succeeded", "failed", "cancelled"] },
      },
    });

    // 本月
    const monthTasks = await this.prisma.aITask.findMany({
      where: { ...baseWhere, createdAt: { gte: monthStart } },
      select: {
        status: true,
        category: true,
        costMicroUsd: true,
      },
    });
    let monthCount = 0;
    let monthSucceeded = 0;
    let monthCost = 0;
    const monthByCategory: Record<string, number> = {};
    for (const t of monthTasks) {
      if (t.status === "pending" || t.status === "running") continue;
      monthCount += 1;
      if (t.status === "succeeded") monthSucceeded += 1;
      if (t.costMicroUsd) monthCost += t.costMicroUsd;
      monthByCategory[t.category] = (monthByCategory[t.category] ?? 0) + 1;
    }
    const monthSuccessRate = monthCount > 0 ? monthSucceeded / monthCount : 0;

    return {
      todayCount,
      monthCount,
      monthCostMicroUsd: monthCost,
      monthSuccessRate,
      monthByCategory,
    };
  }

  // -------------------------------------------------------------------------
  // POST /ai-tasks/:id/rerun
  // -------------------------------------------------------------------------
  async rerun(userId: string, taskId: string): Promise<RerunAITaskResponse> {
    const original = await this.prisma.aITask.findFirst({
      where: { id: taskId, userId },
    });
    if (!original) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.AI_TASK_NOT_FOUND, message: "任务不存在" },
      });
    }
    // 父任务（编排型）暂不支持重跑：onboard_seed_all / analyze_full / consistency_full 走专属 API
    if (isParentType(original.type)) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.AI_TASK_INVALID_INPUT,
          message: "父任务请通过对应入口（生成创建引导 / 全文体检）触发",
        },
      });
    }
    // 重跑是一次真实的付费 LLM 调用，和编辑器里的入队点走同一道配额闸门，
    // 否则配额用尽的用户可以从 /ai-history 无限绕过 QUOTA_EXCEEDED
    await this.quota.assertCanCall(userId, original.category);

    const newId = `t_${ulid()}_${original.type.slice(0, 4)}`;
    await this.prisma.aITask.create({
      data: {
        id: newId,
        userId: original.userId,
        workId: original.workId,
        type: original.type,
        category: original.category,
        status: "pending",
        input: original.input ?? {},
        refKind: original.refKind,
        refId: original.refId,
      },
    });
    await getQueue().add(original.type, { taskId: newId });
    return { taskId: newId };
  }

  // -------------------------------------------------------------------------
  // POST /ai-tasks/:id/hide
  // -------------------------------------------------------------------------
  async hide(userId: string, taskId: string): Promise<{ hidden: boolean }> {
    const t = await this.prisma.aITask.findFirst({
      where: { id: taskId, userId },
      select: { id: true },
    });
    if (!t) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.AI_TASK_NOT_FOUND, message: "任务不存在" },
      });
    }
    const redis = getApiRedis();
    await redis.sadd(HIDDEN_KEY(userId), taskId);
    await redis.expire(HIDDEN_KEY(userId), HIDDEN_TTL_SEC);
    return { hidden: true };
  }

  private async getHiddenIds(userId: string): Promise<string[]> {
    try {
      const redis = getApiRedis();
      return await redis.smembers(HIDDEN_KEY(userId));
    } catch {
      return [];
    }
  }
}

// ============================================================================
// Helpers
// ============================================================================

function extractChapterId(
  input: Record<string, unknown> | null,
  refKind: string | null,
  refId: string | null,
): string | null {
  if (refKind === "chapter" && refId) return refId;
  if (input && typeof input === "object" && typeof input.chapterId === "string") {
    return input.chapterId;
  }
  return null;
}

function previewString(value: unknown, max: number): string | null {
  if (value == null) return null;
  if (typeof value === "string") return truncate(value, max);
  if (typeof value === "object") {
    // 优先取 text / summary / digest
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === "string") return truncate(obj.text, max);
    if (typeof obj.summary === "string") return truncate(obj.summary, max);
    if (typeof obj.digest === "string") return truncate(obj.digest, max);
    if (Array.isArray(obj.items) && obj.items.length > 0) {
      const first = obj.items[0];
      if (typeof first === "string") return truncate(first, max);
      if (first && typeof first === "object") {
        const f = first as Record<string, unknown>;
        const cand = f.opening ?? f.event ?? f.line ?? f.twist ?? f.name;
        if (typeof cand === "string") return truncate(cand, max);
      }
    }
    if (Array.isArray(obj.titles) && typeof obj.titles[0] === "string") {
      return truncate(obj.titles.join(" / "), max);
    }
    if (Array.isArray(obj.suggestions) && obj.suggestions.length > 0) {
      const s = obj.suggestions[0] as Record<string, unknown>;
      if (typeof s.text === "string") return truncate(s.text, max);
    }
    if (typeof obj.hint === "string") return truncate(obj.hint, max);
  }
  return null;
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + "…";
}

interface MapContext {
  workMap: Map<string, { id: string; title: string; coverColor: string }>;
  chapterMap: Map<string, { id: string; number: number; title: string }>;
  childrenCounts: Record<string, number>;
}

function mapTaskToHistoryItem(
  t: {
    id: string;
    type: string;
    category: string;
    status: string;
    progress: number;
    workId: string | null;
    parentTaskId: string | null;
    input: unknown;
    output: unknown;
    error: unknown;
    refKind: string | null;
    refId: string | null;
    modelUsed: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
    costMicroUsd: number | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    createdAt: Date;
  },
  ctx: MapContext,
): AITaskHistoryItem {
  const work = t.workId ? ctx.workMap.get(t.workId) ?? null : null;
  const chapterId = extractChapterId(
    t.input as Record<string, unknown> | null,
    t.refKind,
    t.refId,
  );
  const chapter = chapterId ? ctx.chapterMap.get(chapterId) ?? null : null;
  const baseTitle = TASK_TYPE_TITLE_MAP[t.type] ?? t.type;
  let displayTitle = baseTitle;
  if (chapter) {
    displayTitle = `${baseTitle}·第${chapter.number}章 ${chapter.title}`;
  } else if (work) {
    displayTitle = `${baseTitle}·《${work.title}》`;
  }
  const errPayload = (t.error ?? null) as { code?: unknown; message?: unknown } | null;
  return {
    id: t.id,
    type: t.type,
    category: t.category,
    status: t.status as AITaskStatus,
    progress: t.progress,
    displayTitle,
    workId: t.workId,
    workTitle: work?.title ?? null,
    workCoverColor: work?.coverColor ?? null,
    chapterId: chapter?.id ?? null,
    chapterNumber: chapter?.number ?? null,
    chapterTitle: chapter?.title ?? null,
    parentTaskId: t.parentTaskId,
    isParent: isParentType(t.type),
    childrenCount: ctx.childrenCounts[t.id] ?? 0,
    inputPreview: previewString(t.input, 100),
    outputPreview: previewString(t.output, 200),
    errorCode: typeof errPayload?.code === "string" ? errPayload.code : null,
    errorMessage:
      typeof errPayload?.message === "string" ? errPayload.message : null,
    modelUsed: t.modelUsed,
    promptTokens: t.promptTokens,
    completionTokens: t.completionTokens,
    costMicroUsd: t.costMicroUsd,
    startedAt: t.startedAt?.toISOString() ?? null,
    finishedAt: t.finishedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  };
}

/** UTC+8 当日 0 点 */
function startOfDayUtc8(d: Date): Date {
  const utc8 = new Date(d.getTime() + 8 * 3600_000);
  utc8.setUTCHours(0, 0, 0, 0);
  return new Date(utc8.getTime() - 8 * 3600_000);
}

function startOfMonthUtc8(d: Date): Date {
  const utc8 = new Date(d.getTime() + 8 * 3600_000);
  utc8.setUTCDate(1);
  utc8.setUTCHours(0, 0, 0, 0);
  return new Date(utc8.getTime() - 8 * 3600_000);
}
