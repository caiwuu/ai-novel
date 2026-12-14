/**
 * §18.6 把 LLM 输出落库：
 *   - chapter_check  → Chapter 派生字段 + ConsistencyIssue (scope=chapter)
 *   - consistency_*  → ConsistencyIssue (scope=character|world_entry|foreshadow)
 *   - foreshadow lost → 直接 SQL，不走 LLM
 *   - core_check     → ConsistencyIssue (scope=core)
 *   - pacing_check   → ConsistencyIssue (scope=pacing)
 *   - analyze_full   → AnalysisReport
 */
import { ulid } from "ulid";
import { getPrisma } from "../db";
import type {
  ChapterCheckParsed,
  ConsistencyIssuesParsed,
  CoreCheckParsed,
  PacingCheckParsed,
} from "../prompts/analyze-builders";
import { isSlowBurn, type AnalysisReportPayload } from "@ai-novel/shared";

/** 与 analyze-builders 的 SHORT_CHAPTER_CHARS 同义：短于此不评节奏与爽点 */
const SHORT_CHAPTER_CHARS = 800;

/**
 * 这几类是**密度**判定，需要足够篇幅才谈得上：
 * 300 字的过场戏本来就不该有爽点，说它"爽点密度不足"是废话。
 *
 * goal_unclear 不在其列——"这一章读不出主角在追求什么"在短章上同样成立，
 * 短而无方向恰恰值得提醒。它的噪声来自另一个源头（抱怨字段没填），
 * 由 MISSING_GOAL_RE 单独处理。
 */
const LENGTH_SENSITIVE = new Set([
  "pacing_low",
  "excitement_lack",
  "dialog_overflow",
]);

/**
 * "本章目标没填"这件事的典型措辞——它是元数据缺失，不是写作问题。
 * 模式取自线上真实攒出来的标题，模型换着法说同一件事：
 * 「目标未设定」「目标未明确设定」「无明确目标」「未设定具体可量化的目标」。
 */
const MISSING_GOAL_RE =
  /目标(未|没有?|尚未)\s*(设定|设置|设(?!计)|填写|明确|给出)|(未|没有|尚未)\s*(明确)?\s*设[定置].{0,8}目标|无明确目标|缺(少|乏)明确.{0,4}目标|未设.{0,6}目标/;

/**
 * 丢掉必然成立的废话 issue。
 *
 * 提示词里已经交代过这两条，但提示词是建议、代码才是保证——实测 25 章的 demo
 * 攒出 66 条问题，其中 46 条是"缺爽点"和"目标未设定"，作者根本不会去看。
 */
function dropNoiseIssues<T extends { category: string; title: string; detail: string }>(
  issues: T[],
  plainText: string,
): T[] {
  const short = plainText.length < SHORT_CHAPTER_CHARS;
  return issues.filter((i) => {
    if (short && LENGTH_SENSITIVE.has(i.category)) return false;
    // 无论长短，"你没填目标字段"都不该占一条问题
    if (
      i.category === "goal_unclear" &&
      (MISSING_GOAL_RE.test(i.title) || MISSING_GOAL_RE.test(i.detail))
    ) {
      return false;
    }
    return true;
  });
}

/**
 * 「特质没出现」不是 OOC：OOC 是角色做了与设定相反的事。
 * 真实模型（DeepSeek V4）在 14 章 demo 上给出 13 条"苏离的盲信缺陷在本章未被触发 / 未体现"，
 * 每章一条，而全书角色一致性检查本来就会看缺陷长期缺席——逐章重复只是噪音。
 */
const TRAIT_NOT_SHOWN_RE =
  /(未|没有|没).{0,6}(体现|触发|触及|触碰|起作用|发挥作用|测试|考验|展现|表现出)|缺席/;
/** 「无从判断」类：模型自己承认没依据，却仍然产出一条 issue */
const NO_BASIS_RE = /(无|没有)(实际)?(出场|行为)可判|无从判断|无法判断|不足以判断|仅被提及/;

/** 模型在 detail 里自己承认「其实符合设定」——这不是 ooc */
const ADMITS_CONSISTENT_RE =
  /符合(其|他|她|角色)?的?(缺陷|设定|人设|性格)(表现|逻辑)?|与(其|他|她|角色)?的?(缺陷|设定|人设|性格)(并)?(不矛盾|一致|相符)/;
const HEDGE_RE = /微妙|略显|略有|略偏|稍显|稍有|轻微|可以解释为|可解释为|也说得通/;
/** 悬疑类章节停在悬而未决的疑问上是写法，不是「目标不清」 */
const OPEN_ENDING_RE = /悬置|悬而未决|未形成.{0,4}闭环|未(给出|揭晓|揭开)(答案|谜底)|收束于.{0,6}疑问/;

/**
 * 还在写（writing / draft）的章没达成「本章目标」是正常的——目标是写完时的终点，
 * 不是现在的状态。只有标了 done 的章才拿目标去对照。
 */
function dropUnfinishedGoal<T extends { category: string; title: string; detail?: string }>(
  issues: T[],
  status: string,
): T[] {
  if (status === "done") return issues;
  return issues.filter(
    (i) => i.category !== "goal_unclear" || !/目标/.test(`${i.title} ${i.detail ?? ""}`),
  );
}

function admitsConsistent(detail: string): boolean {
  const m = ADMITS_CONSISTENT_RE.exec(detail);
  if (!m) return false;
  // 「符合缺陷表现；然而……」后面另有指控的，保留交给作者判断
  return !/然而|但是|但/.test(detail.slice(m.index + m[0].length));
}

/** 「没写明是否…」是信息缺口，不是违规：规则没被违反，只是没交代 */
const UNSTATED_RE = /(未|没有?)(明确|写明|交代|说明|提及)(是否|有没有)|(未|没有?)(交代|说明|写)清楚/;
/** 规则「本章没用上」不是违反规则 */
const RULE_UNUSED_RE = /(未|没有?)被?(触发|提及|利用|呼应|用到|涉及)/;

function dropNonFindings<T extends { category: string; title: string; detail?: string }>(
  issues: T[],
): T[] {
  const out = issues.filter((i) => {
    if (NO_BASIS_RE.test(i.title)) return false;
    if (i.category === "ooc" && TRAIT_NOT_SHOWN_RE.test(i.title)) return false;
    if (i.category === "ooc" && admitsConsistent(i.detail ?? "")) return false;
    // ooc 自己都在打折扣（「微妙张力」「略有冲突」「可以解释为」）——作者看了也不知道改不改
    if (i.category === "ooc" && HEDGE_RE.test(`${i.title} ${i.detail ?? ""}`)) return false;
    if (i.category === "rule_break" && UNSTATED_RE.test(`${i.title} ${i.detail ?? ""}`)) return false;
    if (i.category === "rule_break" && RULE_UNUSED_RE.test(i.title)) return false;
    return true;
  });
  // 冲击力类意见每次输出最多留一条（提示词也这么要求，这里兜底）
  let seenExcitement = false;
  return out.filter((i) => {
    if (i.category !== "excitement_lack") return true;
    if (seenExcitement) return false;
    seenExcitement = true;
    return true;
  });
}

/**
 * 慢热类作品里，「反应太克制 / 揭晓后没有情绪爆点」是文风不是缺陷。
 * 提示词已经说了，但模型读全文时仍会反复这么报（实测一本悬疑 14 章报出 8 条），代码兜底。
 */
const RESTRAINT_RE =
  /克制|留白|点到即止|带过|一笔|(没有|未|无)(追问|进一步|即时反应|情绪爆发)|仅(以|止于|用)|反应(仅|只)|情绪爆点|冲击力|平淡|略平|平缓|可截图|解气/;

const REACTION_MISSING_RE = /(缺少|缺乏|没有)(即时)?(反应|追问)/;

function dropRestraintComplaints<T extends { category: string; title: string; detail?: string }>(
  issues: T[],
  slowBurn: boolean,
): T[] {
  if (!slowBurn) return issues;
  return issues.filter((i) => {
    const text = `${i.title} ${i.detail ?? ""}`;
    if (i.category === "excitement_lack") return !RESTRAINT_RE.test(text);
    // 换个类别说同一件事：「揭示后缺少即时反应」被报成节奏问题
    if (i.category === "pacing_low") return !REACTION_MISSING_RE.test(text);
    if (i.category === "goal_unclear") return !OPEN_ENDING_RE.test(text);
    return true;
  });
}

/** 仅供测试脚本使用 */
export const __testing = {
  dropNoiseIssues,
  dropNonFindings,
  dropRestraintComplaints,
  dropUnfinishedGoal,
};

// ---------------------------------------------------------------------------
// 同输出内去重:相同 (level, category, title) 视为同一类问题,只保留首条。
// 主要解决 mock provider / 真 LLM 偶尔在一次响应里给出多条同标题 issue 的情况。
// ---------------------------------------------------------------------------
function dedupSameTitle<T extends { level: string; category: string; title: string }>(
  issues: T[],
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const i of issues) {
    const key = `${i.level}|${i.category}|${i.title.trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------------------
// chapter_check
// ---------------------------------------------------------------------------

export async function writeChapterCheck(args: {
  taskId: string;
  workId: string;
  chapterId: string;
  contentHashAtStart: string | null; // 任务开始时 chapter.contentHash
  output: ChapterCheckParsed;
}): Promise<{ kept: boolean; reason?: string }> {
  const prisma = getPrisma();
  const ch = await prisma.chapter.findUnique({
    where: { id: args.chapterId },
    select: {
      contentHash: true,
      plainText: true,
      status: true,
      work: { select: { genre: true, style: true } },
    },
  });
  if (!ch) return { kept: false, reason: "chapter_not_found" };

  // 防过期：任务期间 chapter 又被改了 → 丢弃
  if (
    args.contentHashAtStart &&
    ch.contentHash &&
    ch.contentHash !== args.contentHashAtStart
  ) {
    return { kept: false, reason: "chapter_changed_during_task" };
  }

  // 同输出内去重(LLM 偶尔给同标题多条)
  const dedupedIssues = dropUnfinishedGoal(
    dropRestraintComplaints(
      dropNoiseIssues(dropNonFindings(dedupSameTitle(args.output.issues)), ch.plainText ?? ""),
      isSlowBurn(ch.work.genre, ch.work.style),
    ),
    ch.status,
  );

  // 根据 issues 算 flags：有 high 标 fire；只有 mid/low 标 warn；无则清空
  const hasHigh = dedupedIssues.some((i) => i.level === "high");
  const hasMid = dedupedIssues.some((i) => i.level === "mid");
  const newFlags: string[] = hasHigh ? ["fire"] : hasMid ? ["warn"] : [];

  await prisma.$transaction([
    prisma.chapter.update({
      where: { id: args.chapterId },
      data: {
        conflictScore: Math.round(args.output.conflictScore),
        excitementCount: args.output.excitementCount,
        pacingLabel: args.output.pacingLabel,
        // 对话占比从正文精确统计，不用 LLM 的估计值：这是个可算的量，
        // 而且体检常以 digest 为输入，digest 里根本没有对话原文。
        dialogRatio: computeDialogRatio(ch.plainText),
        goalDelivered: args.output.goalDelivered,
        flags: newFlags,
        analyzedAt: new Date(),
        analyzedHash: ch.contentHash,
      },
    }),
    // 分场得分写回 Scene。
    // 提示词要 1-based，模型有时给 0-based，所以按实际最小值归一，
    // 而不是硬减 1（否则整体错位一场，比不写还糟）。
    ...normalizeSceneScores(args.output.sceneScores).map((s) =>
      prisma.scene.updateMany({
        // 场景在体检期间被增删时对不上的那些自然匹配不到，跳过即可
        where: { chapterId: args.chapterId, order: s.order },
        data: {
          conflictScore: Math.round(s.conflictScore),
          excitementCount: s.excitementCount,
        },
      }),
    ),
    // 先把同 chapter 的旧 chapter_check issues 标 ai_rerun
    prisma.consistencyIssue.updateMany({
      where: {
        workId: args.workId,
        scope: "chapter",
        scopeId: args.chapterId,
        resolvedAt: null,
      },
      data: {
        resolvedAt: new Date(),
        resolvedBy: "ai_rerun",
      },
    }),
    // 写新 issues
    prisma.consistencyIssue.createMany({
      data: dedupedIssues.map((i) => ({
        id: `iss_${ulid()}`,
        workId: args.workId,
        scope: "chapter",
        scopeId: args.chapterId,
        level: i.level,
        category: i.category,
        title: i.title,
        chapterRefs: [args.chapterId],
        detail: i.detail,
        fix: i.fix ?? null,
        taskId: args.taskId,
      })),
    }),
  ]);

  return { kept: true };
}

// ---------------------------------------------------------------------------
// consistency_character / consistency_world_rule
// ---------------------------------------------------------------------------

/**
 * 角色弧线状态写回。作者手改过（arcEditedAt 非空）就不动——那是作者对自己角色的判断，
 * AI 只在作者把它「交还给 AI 跟踪」之后才继续更新。
 */
export async function writeCharacterArc(args: {
  characterId: string;
  arc: { stage: number; progress: number; currentEmotion: string; recentChange: string } | undefined;
  asOfChapter: number | null;
}): Promise<{ written: boolean; reason?: string }> {
  if (!args.arc) return { written: false, reason: "no_arc" };
  if (args.asOfChapter == null) return { written: false, reason: "never_appeared" };
  const res = await getPrisma().character.updateMany({
    where: { id: args.characterId, arcEditedAt: null },
    data: {
      arcStage: args.arc.stage,
      arcProgress: args.arc.progress,
      currentEmotion: args.arc.currentEmotion.slice(0, 40),
      recentChange: args.arc.recentChange.slice(0, 200),
      arcAsOfChapter: args.asOfChapter,
    },
  });
  return res.count > 0 ? { written: true } : { written: false, reason: "manual_lock" };
}

export async function writeConsistencyIssues(args: {
  taskId: string;
  workId: string;
  // timeline 的 scopeId = workId：跨章问题不属于任何单个角色或规则
  scope: "character" | "world_entry" | "timeline";
  scopeId: string;
  output: ConsistencyIssuesParsed;
}): Promise<void> {
  const prisma = getPrisma();

  // 1) 本次输出内自去重
  const localDeduped = dropNonFindings(dedupSameTitle(args.output.issues));

  // 2) 跨同 task 调用去重:本次 analyze 父任务已写入的同 (scope, level, category, title)
  //    视为同一类问题,跳过本 scopeId 的重复入库。
  //    (典型场景:8 个角色一致性子任务里多个角色都被指出"性格出戏",只在第一个角色入库一次)
  let toInsert = localDeduped;
  if (localDeduped.length > 0) {
    const existing = await prisma.consistencyIssue.findMany({
      where: {
        workId: args.workId,
        scope: args.scope,
        taskId: args.taskId,
        resolvedAt: null,
      },
      select: { level: true, category: true, title: true },
    });
    const existKeys = new Set(
      existing.map((e) => `${e.level}|${e.category}|${e.title.trim()}`),
    );
    toInsert = localDeduped.filter(
      (i) => !existKeys.has(`${i.level}|${i.category}|${i.title.trim()}`),
    );
  }

  await prisma.$transaction([
    prisma.consistencyIssue.updateMany({
      where: {
        workId: args.workId,
        scope: args.scope,
        scopeId: args.scopeId,
        resolvedAt: null,
        // 不要把本次刚写入的"主条"也标 ai_rerun(主条在别的 scopeId 上,不受影响;
        // 这里只清掉历史遗留 issues)
        taskId: { not: args.taskId },
      },
      data: { resolvedAt: new Date(), resolvedBy: "ai_rerun" },
    }),
    prisma.consistencyIssue.createMany({
      data: toInsert.map((i) => ({
        id: `iss_${ulid()}`,
        workId: args.workId,
        scope: args.scope,
        scopeId: args.scopeId,
        level: i.level,
        category: i.category,
        title: i.title,
        chapterRefs: i.chapterRefs,
        detail: i.detail,
        fix: i.fix ?? null,
        taskId: args.taskId,
      })),
    }),
  ]);
}

// ---------------------------------------------------------------------------
// foreshadow_lost — 纯 SQL，不走 LLM
//   规则：active 状态且最后推进章距 currentMaxChapter > 8 → 一条 mid issue
// ---------------------------------------------------------------------------

/** 把模型给的场号（1-based 或 0-based 都可能）归一成 Scene.order（0-based）。 */
function normalizeSceneScores(
  rows: Array<{ index: number; conflictScore: number; excitementCount: number }> | undefined,
): Array<{ order: number; conflictScore: number; excitementCount: number }> {
  if (!rows || rows.length === 0) return [];
  const base = Math.min(...rows.map((r) => r.index));
  return rows.map((r) => ({
    order: r.index - base,
    conflictScore: r.conflictScore,
    excitementCount: r.excitementCount,
  }));
}

/**
 * 对话占比 = 引号内字符数 / 正文总字符数。
 *
 * 中文小说的对话几乎都在成对引号里，正则能算准，没必要花 token 让模型猜。
 * 全角「」『』“”和半角 "" 都认——不同作者习惯不同，混用也很常见。
 * 未闭合的引号（章末断在半句）不计入，避免把后半章全算成对话。
 */
export function computeDialogRatio(plainText: string | null): number | null {
  const text = (plainText ?? "").trim();
  if (text.length < 20) return null; // 太短算出来没意义
  const patterns = [
    /「([^」]*)」/g,
    /『([^』]*)』/g,
    /\u201c([^\u201d]*)\u201d/g,
    /"([^"]*)"/g,
  ];
  let inQuote = 0;
  for (const re of patterns) {
    for (const m of text.matchAll(re)) inQuote += m[1].length;
  }
  return Math.min(1, Math.round((inQuote / text.length) * 1000) / 1000);
}

export async function writeForeshadowLost(args: {
  taskId: string;
  workId: string;
}): Promise<{ created: number }> {
  const prisma = getPrisma();
  const maxCh = await prisma.chapter.aggregate({
    where: { workId: args.workId, deletedAt: null },
    _max: { number: true },
  });
  const cur = maxCh._max.number ?? 0;
  if (cur === 0) return { created: 0 };

  const fores = await prisma.foreshadow.findMany({
    where: { workId: args.workId, status: "active" },
    include: {
      chapterLinks: {
        include: { chapter: { select: { number: true, deletedAt: true } } },
      },
    },
  });

  /*
   * plantedAt 存的是章节 id，是目前唯一真实存在的"这条伏笔埋在第几章"信息。
   *
   * 原实现只看 chapterLinks，而 ChapterForeshadow 这张表从建库起就没有任何生产方
   * （「提取本章伏笔」写的是 Foreshadow.plantedAt，不写关联表）。结果 last 恒为 0、
   * gap 恒等于当前最大章号：书一过第 8 章，所有 active 伏笔全部误报；过第 15 章
   * 全部升级成 high，每条在综合分里扣 8 分，报告直接失真。
   * 这里改成"关联表 ∪ plantedAt"取最大值。
   */
  const plantedIds = [
    ...new Set(fores.map((f) => f.plantedAt).filter((v): v is string => !!v)),
  ];
  const plantedRows = plantedIds.length
    ? await prisma.chapter.findMany({
        where: { id: { in: plantedIds }, deletedAt: null },
        select: { id: true, number: true },
      })
    : [];
  const numberByChapterId = new Map(plantedRows.map((c) => [c.id, c.number]));

  // 先清掉旧 lost issues
  await prisma.consistencyIssue.updateMany({
    where: {
      workId: args.workId,
      scope: "foreshadow",
      category: "foreshadow_lost",
      resolvedAt: null,
    },
    data: { resolvedAt: new Date(), resolvedBy: "ai_rerun" },
  });

  let created = 0;
  for (const f of fores) {
    const ns = f.chapterLinks
      .map((l) => l.chapter)
      .filter((c) => c.deletedAt === null)
      .map((c) => c.number);
    const planted = f.plantedAt ? numberByChapterId.get(f.plantedAt) : undefined;
    if (planted != null) ns.push(planted);
    // 完全没有位置信息时无法度量间隔，不报——报出来只会是"已 N 章未推进（最近一次在第 0 章）"
    // 这种既不准确也不可执行的噪音
    if (ns.length === 0) continue;
    const last = Math.max(...ns);
    const gap = cur - last;
    if (gap >= 8) {
      await prisma.consistencyIssue.create({
        data: {
          id: `iss_${ulid()}`,
          workId: args.workId,
          scope: "foreshadow",
          scopeId: f.id,
          level: gap >= 15 ? "high" : "mid",
          category: "foreshadow_lost",
          title: `伏笔《${f.title}》已 ${gap} 章未推进`,
          chapterRefs: [],
          detail: `最近一次推进在第 ${last} 章；当前已写到第 ${cur} 章。距离过长容易被读者遗忘。`,
          fix:
            gap >= 15
              ? "建议在最近 2 章内安排回收，或者改写为 dropped"
              : "建议在最近 5 章内回到这条线",
          taskId: args.taskId,
        },
      });
      created += 1;
    }
  }
  return { created };
}

// ---------------------------------------------------------------------------
// pacing_check
// ---------------------------------------------------------------------------

export async function writePacingCheck(args: {
  taskId: string;
  workId: string;
  output: PacingCheckParsed;
}): Promise<void> {
  const prisma = getPrisma();
  await prisma.consistencyIssue.updateMany({
    where: {
      workId: args.workId,
      scope: "pacing",
      resolvedAt: null,
    },
    data: { resolvedAt: new Date(), resolvedBy: "ai_rerun" },
  });
  if (args.output.lows.length === 0) return;

  // 同输出内按区间标题去重；提示词要求低谷至少连续 3 章，模型常报 2 章的，这里兜底
  const seen = new Set<string>();
  const lows = args.output.lows.filter((l) => {
    if (l.endChapter - l.startChapter + 1 < 3) return false;
    const key = `${l.startChapter}-${l.endChapter}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  await prisma.consistencyIssue.createMany({
    data: lows.map((l) => ({
      id: `iss_${ulid()}`,
      workId: args.workId,
      scope: "pacing",
      scopeId: args.workId,
      level: "mid" as const,
      category: "pacing_low" as const,
      title: `第 ${l.startChapter}-${l.endChapter} 章节奏低谷`,
      chapterRefs: [],
      detail: l.suggestion,
      fix: l.suggestion,
      taskId: args.taskId,
    })),
  });
}

// ---------------------------------------------------------------------------
// core_check
// ---------------------------------------------------------------------------

export async function writeCoreCheck(args: {
  taskId: string;
  workId: string;
  output: CoreCheckParsed;
}): Promise<void> {
  const prisma = getPrisma();
  await prisma.consistencyIssue.updateMany({
    where: {
      workId: args.workId,
      scope: "core",
      resolvedAt: null,
    },
    data: { resolvedAt: new Date(), resolvedBy: "ai_rerun" },
  });
  if (args.output.drifted.length === 0) return;

  // 只认指向已写章节的证据：引用了未动笔章（或不存在的章）的条目剔掉那一章，
  // 剔完一章不剩就整条不要——证据是编的，结论也站不住
  const written = new Set(
    (
      await prisma.chapter.findMany({
        where: { workId: args.workId, deletedAt: null, digest: { not: null } },
        select: { id: true },
      })
    ).map((c) => c.id),
  );

  // 同输出内按 field 去重(同一字段不应被报告多次)
  const seenField = new Set<string>();
  const drifted = args.output.drifted
    .map((d) => ({ ...d, chapterRefs: d.chapterRefs.filter((id) => written.has(id)) }))
    .filter((d, i) => args.output.drifted[i].chapterRefs.length === 0 || d.chapterRefs.length > 0)
    .filter((d) => {
      if (seenField.has(d.field)) return false;
      seenField.add(d.field);
      return true;
    });
  if (drifted.length === 0) return;

  await prisma.consistencyIssue.createMany({
    data: drifted.map((d) => ({
      id: `iss_${ulid()}`,
      workId: args.workId,
      scope: "core",
      scopeId: args.workId,
      level: d.severity,
      category: "core_drift" as const,
      title: `内核漂移：${labelOfField(d.field)}`,
      chapterRefs: d.chapterRefs,
      detail: d.why,
      fix: null,
      taskId: args.taskId,
    })),
  });
}

function labelOfField(f: CoreCheckParsed["drifted"][number]["field"]): string {
  return {
    desire: "主角欲望",
    obstacle: "外部阻碍",
    flaw: "内心缺陷",
    conflict: "核心冲突",
    cost: "失败代价",
  }[f];
}

// ---------------------------------------------------------------------------
// analyze_full → AnalysisReport
// ---------------------------------------------------------------------------

export async function writeAnalysisReport(args: {
  workId: string;
  payload: AnalysisReportPayload;
}): Promise<{ id: string }> {
  const prisma = getPrisma();
  const id = `rpt_${ulid()}`;
  await prisma.analysisReport.create({
    data: {
      id,
      workId: args.workId,
      payload: args.payload as unknown as object,
      basisChapters: args.payload.basis.chapters,
      basisWords: args.payload.basis.words,
    },
  });
  return { id };
}
