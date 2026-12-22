import { createHash } from "node:crypto";
import {
  splitParagraphs,
  type ImpactItem,
  type ImpactLevel,
  type ImpactOutput,
  type ImpactTaskInput,
} from "@ai-novel/shared";
import { getPrisma } from "../db";
import { env } from "../env";
import { estimateCost } from "../llm/cost";
import { getLLM, type LLMChatResult } from "../llm/llm-client";
import { mockLLM } from "../llm/mock";
import {
  BRIEF_SYSTEM,
  CHAPTER_SYSTEM,
  PLAN_SYSTEM,
  changedText,
  chapterText,
  planText,
  type ImpactPlan,
} from "../prompts/impact-builders";
import { aiTaskService } from "./ai-task.service";
import { isCancelRequested } from "./cancel-flag";

/** 一次分析同时读多少章。供应商限流时由重试兜底 */
const CONCURRENCY = 12;
const JSON_TRIES = 3;
const CALL_TRIES = 5;

export class ImpactCancelledError extends Error {}

interface Para { id: string; index: number; text: string }
interface Ch { id: string; n: number; number: number; title: string; paras: Para[]; hash: string; brief: string | null }
interface RawImpact { paras: string[]; level?: string; quote?: string; why?: string }

/**
 * 改动影响 = 逐章直读：
 *   1 每章备一段梗概（正文没变就用上次的）
 *   2 按全书梗概推演：改动后哪些事不再成立
 *   3 带着推演逐章读原文，各章并行
 */
export async function runImpactAnalysis(taskId: string, input: ImpactTaskInput): Promise<{
  output: ImpactOutput;
  usage: { modelUsed: string; promptTokens: number; completionTokens: number; costMicroUsd: number };
}> {
  const usage = { modelUsed: "n/a", promptTokens: 0, completionTokens: 0, costMicroUsd: 0 };
  const chapters = await loadChapters(input.workId);
  if (!chapters.length) throw new Error("这部作品还没有正文");

  const guard = async () => { if (await isCancelRequested(taskId)) throw new ImpactCancelledError(); };
  const ask = <T>(system: string, user: string, check: (v: T) => string | null) =>
    askJson<T>(system, user, check, guard, (r) => {
      usage.modelUsed = r.modelUsed;
      usage.promptTokens += r.promptTokens;
      usage.completionTokens += r.completionTokens;
      usage.costMicroUsd += estimateCost(r);
    });

  // ---- 1) 梗概。进度：梗概占 0-35，推演到 40，逐章读 40-100
  const need = chapters.filter((c) => !c.brief);
  let done = 0;
  await pool(need, async (c) => {
    try {
      const r = await ask<{ brief: string }>(BRIEF_SYSTEM, chapterText(c.n, c.title, c.paras), (v) =>
        typeof v.brief === "string" && v.brief.trim() ? null : "缺 brief");
      c.brief = r.brief.trim();
      // 原生 SQL：不能碰 updatedAt，否则“最近改过的章”和本地草稿的新旧判断都会乱
      await getPrisma().$executeRaw`UPDATE "Chapter" SET "impactBrief" = ${c.brief}, "impactBriefHash" = ${c.hash} WHERE id = ${c.id}`;
    } catch (e) {
      if (e instanceof ImpactCancelledError || isFatal(e)) throw e;
      // 缺一章梗概只影响推演，正文照样会逐章读到
      console.warn(`[impact] brief failed ch=${c.id}:`, (e as Error).message);
    }
    await aiTaskService.setProgress(taskId, 2 + (++done / need.length) * 33);
  });

  await aiTaskService.setProgress(taskId, 35);

  // ---- 2) 推演
  const home = input.change ? chapters.find((c) => c.id === input.change!.chapterId) : undefined;
  const changeParas = (input.change?.paragraphs ?? []).map((p) => ({ id: `${home?.n ?? 0}-${p.index + 1}`, text: p.text }));
  const where = input.change && !changeParas.length ? `（发生在第${home?.n ?? input.change.chapterNumber}章）` : "";
  const changed = changedText(input.ask + where, changeParas);
  const briefs = chapters.map((c) => `第${c.n}章：${c.brief ?? "（暂无梗概）"}`).join("\n");
  const rawPlan = await ask<Partial<ImpactPlan>>(PLAN_SYSTEM, `【全书梗概】\n${briefs}\n\n${changed}`, (v) =>
    isStrings(v.gone) && isStrings(v.mentions) ? null : "缺 gone 或 mentions");
  const plan: ImpactPlan = { gone: rawPlan.gone ?? [], mentions: rawPlan.mentions ?? [], keep: isStrings(rawPlan.keep) ? rawPlan.keep : [] };
  await aiTaskService.setProgress(taskId, 40);

  // ---- 3) 逐章读
  const head = changed + planText(plan);
  const skip = new Set(changeParas.map((p) => p.id));
  const found = new Map<string, ImpactItem[]>();
  const failed: Ch[] = [];
  let firstError: unknown;
  done = 0;
  await pool(chapters, async (c) => {
    const ids = new Set(c.paras.map((p) => p.id));
    try {
      const r = await ask<{ impacts: RawImpact[] }>(CHAPTER_SYSTEM, `${head}\n\n${chapterText(c.n, c.title, c.paras)}`, (v) => {
        if (!Array.isArray(v.impacts)) return "缺 impacts";
        for (const i of v.impacts) {
          if (!isStrings(i?.paras) || !i.paras.length) return "有一条缺 paras";
          const bad = i.paras.find((p) => !ids.has(p));
          if (bad) return `段落 ${bad} 不在本章`;
        }
        return null;
      });
      found.set(c.id, toItems(c, r.impacts, skip));
    } catch (e) {
      if (e instanceof ImpactCancelledError || isFatal(e)) throw e;
      firstError ??= e;
      failed.push(c);
      console.warn(`[impact] chapter failed ch=${c.id}:`, (e as Error).message);
    }
    await aiTaskService.setProgress(taskId, 40 + (++done / chapters.length) * 59);
  });
  if (failed.length === chapters.length) throw firstError;

  return {
    output: {
      items: chapters.flatMap((c) => found.get(c.id) ?? []),
      gone: plan.gone,
      keep: plan.keep,
      chapterCount: chapters.length,
      charCount: chapters.reduce((n, c) => n + c.paras.reduce((m, p) => m + p.text.length, 0), 0),
      failedChapters: chapters.filter((c) => failed.includes(c)).map((c) => ({ chapterId: c.id, chapterNumber: c.number, chapterTitle: c.title })),
    },
    usage,
  };
}

/** 同一组段落的几条理由并成一条；级别取重的；只点到被改段落本身的不列 */
function toItems(c: Ch, raw: RawImpact[], skip: Set<string>): ImpactItem[] {
  const byId = new Map(c.paras.map((p) => [p.id, p]));
  const merged = new Map<string, ImpactItem>();
  for (const r of raw) {
    const ids = [...new Set(r.paras)].filter((p) => !skip.has(p));
    if (!ids.length) continue;
    const paras = ids.map((p) => byId.get(p)!).sort((a, b) => a.index - b.index);
    const level: ImpactLevel = r.level === "indirect" ? "indirect" : "direct";
    const why = (r.why ?? "").trim() || "（AI 没有给出理由）";
    const q = (r.quote ?? "").trim();
    const quote = q && paras.some((p) => p.text.includes(q)) ? q : null;
    const key = paras.map((p) => p.id).join(",");
    const hit = merged.get(key);
    if (hit) {
      if (level === "direct") hit.level = "direct";
      if (!hit.why.includes(why)) hit.why += `；${why}`;
      hit.quote ??= quote;
    } else {
      merged.set(key, {
        id: `${c.id}:${paras.map((p) => p.index).join("-")}`,
        chapterId: c.id, chapterNumber: c.number, chapterTitle: c.title, level,
        paragraphs: paras.map(({ index, text }) => ({ index, text })), quote, why,
      });
    }
  }
  return [...merged.values()].sort((a, b) => a.paragraphs[0].index - b.paragraphs[0].index);
}

/** 阅读顺序 = 卷序 + 卷内序；没写正文的章跳过 */
async function loadChapters(workId: string): Promise<Ch[]> {
  const rows = await getPrisma().chapter.findMany({
    where: { workId, deletedAt: null, work: { deletedAt: null } },
    select: { id: true, number: true, title: true, plainText: true, impactBrief: true, impactBriefHash: true },
    orderBy: [{ volume: { order: "asc" } }, { order: "asc" }],
  });
  const written = rows.map((r) => ({ r, paras: splitParagraphs(r.plainText) })).filter((x) => x.paras.length);
  // 段落编号里的章号要唯一，也要和作者说的“第几章”一致；章号有重复时退回阅读顺序
  const unique = new Set(written.map((x) => x.r.number)).size === written.length;
  return written.map(({ r, paras }, i) => {
    const n = unique ? r.number : i + 1;
    const hash = createHash("sha256").update(paras.join("\n")).digest("hex").slice(0, 16);
    return {
      id: r.id, n, number: r.number, title: r.title, hash,
      paras: paras.map((text, k) => ({ id: `${n}-${k + 1}`, index: k, text })),
      brief: r.impactBriefHash === hash ? r.impactBrief : null,
    };
  });
}

/** 输出不合格时带着原因重试；网络与限流退避后重试 */
async function askJson<T>(
  system: string,
  user: string,
  check: (v: T) => string | null,
  guard: () => Promise<void>,
  onUsage: (r: LLMChatResult) => void,
): Promise<T> {
  const llm = env.LLM_MOCK ? mockLLM : getLLM();
  let extra = "", bad = 0, broken = 0;
  for (;;) {
    await guard();
    let res: LLMChatResult;
    try {
      // 边等 AI 边看有没有被取消，不然点了取消还要等这一次读完
      res = await untilCancelled(guard, llm.chat({
        messages: [{ role: "system", content: system }, { role: "user", content: user + extra }],
        // 反复写出同一处坏 JSON 时换个温度才跳得出来
        temperature: bad < JSON_TRIES ? 0.1 : 0.5,
        maxTokens: 16000,
      }));
    } catch (e) {
      if (e instanceof ImpactCancelledError || isFatal(e) || ++broken >= CALL_TRIES) throw e;
      await new Promise((ok) => setTimeout(ok, 2000 * broken * (1 + Math.random())));
      continue;
    }
    onUsage(res);
    let err: string;
    try {
      const t = res.content;
      const v = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)) as T;
      const problem = check(v);
      if (!problem) return v;
      err = problem;
    } catch (e) { err = (e as Error).message; }
    if (++bad >= JSON_TRIES * 2) throw new Error(`AI 输出多次不合格：${err}`);
    extra = `\n\n上次输出不合格：${err}。请重新输出完整 JSON。`;
  }
}

async function untilCancelled<T>(guard: () => Promise<void>, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setInterval> | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    // 只认“已取消”；Redis 偶尔读不到不该打断分析
    timer = setInterval(() => guard().catch((e) => { if (e instanceof ImpactCancelledError) reject(e); }), 1000);
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    clearInterval(timer);
    work.catch(() => {});
  }
}

/** 密钥失效、欠费这类重试也没用的错误，立刻停，别把几百章都试一遍 */
function isFatal(e: unknown): boolean {
  const status = (e as { status?: number }).status;
  return status === 401 || status === 402 || status === 403;
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

async function pool<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0, stopped = false;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (!stopped && next < items.length) {
      try { await fn(items[next++]); } catch (e) { stopped = true; throw e; }
    }
  }));
}
