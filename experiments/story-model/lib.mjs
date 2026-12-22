import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEMO_CHAPTERS } from "../../apps/api/prisma/demo-novel.ts";

const require = createRequire(new URL("../../apps/worker/package.json", import.meta.url));
const OpenAI = require("openai").default ?? require("openai");
const { parseLlmExtraHeaders, llmThinkingField } = require("@ai-novel/shared");
const env = require("dotenv").parse(readFileSync(fileURLToPath(new URL("../../apps/worker/.env", import.meta.url))));

export const MODEL = process.env.KV_MODEL || env.LLM_DEFAULT_MODEL;
export const THINKING = process.env.KV_THINKING ?? env.LLM_THINKING ?? "";
const client = new OpenAI({
  baseURL: env.LLM_BASE_URL, apiKey: env.LLM_API_KEY, timeout: 240_000, maxRetries: 2,
  defaultHeaders: parseLlmExtraHeaders(env.LLM_EXTRA_HEADERS, `ses_kernel_${process.pid}`),
});

export const usage = { calls: 0, in: 0, out: 0, retries: 0 };

/** 要求只返回 JSON；解析或校验失败时带着错误重试，默认最多 3 次；允许更多次时，第 4 次起提高温度，避免反复写出同一处坏 JSON */
export async function askJson(system, user, check = () => null, tries = 3) {
  let extra = "";
  for (let i = 0; i < tries; i++) {
    const r = await client.chat.completions.create({
      model: MODEL, temperature: i < 3 ? 0.1 : 0.5, max_tokens: 16000, ...llmThinkingField(THINKING),
      messages: [{ role: "system", content: system }, { role: "user", content: user + extra }],
    });
    usage.calls++; usage.in += r.usage?.prompt_tokens ?? 0; usage.out += r.usage?.completion_tokens ?? 0;
    const t = r.choices[0]?.message?.content ?? "";
    let err;
    try {
      const v = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
      err = check(v);
      if (!err) return v;
    } catch (e) { err = String(e.message); }
    usage.retries++;
    extra = `\n\n上次输出不合格：${err}。请重新输出完整 JSON。`;
  }
  throw new Error(`连续 ${tries} 次输出不合格` + extra);
}

/** 长篇用 BOOK=<book.json 路径> 载入，正文不进仓库；默认是演示作品 */
const source = process.env.BOOK
  ? JSON.parse(readFileSync(process.env.BOOK, "utf8")).map((c) => ({ number: c.n, title: c.title, paragraphs: c.paras }))
  : DEMO_CHAPTERS;
export const STORY_DIR = process.env.BOOK ? "out/long" : "out";
export const chapters = source.filter((c) => c.paragraphs.length)
  .map((c) => ({ n: c.number, title: c.title, paras: c.paragraphs.map((t, i) => ({ id: `${c.number}-${i + 1}`, t })) }));
export const paraText = new Map(chapters.flatMap((c) => c.paras.map((p) => [p.id, p.t])));
export const showChapter = (c) => `【第${c.n}章 ${c.title}】\n` + c.paras.map((p) => `[${p.id}] ${p.t}`).join("\n");

export async function pool(jobs, n = 4) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) { const k = i++; out[k] = await jobs[k](); } }));
  return out;
}
