/**
 * 影响分析，三种做法：
 *   full    对照组：整本原文直接给模型（长篇放不下，只是短篇里的参照）
 *   model   只给故事模型，不给任何原文
 *   verify  故事模型找候选（含依赖图上的下游），再只取候选段落的原文逐条核对
 *   graph   从不通读全书或整个故事模型：关键词检索 + 依赖图下游找候选，再核对原文。唯一能放大到长篇的做法
 *   deps    只沿依赖图追下游找候选（不检索、不通读），再核对原文。设定类改动没有起点段落，用检索词定位起点
 *   v2      需第二版故事模型：先定位被改的固定条目（含代称的全部提及）+ 依赖下游，再核对原文，并标明各段涉及谁
 *   keyword 对照组：同样的检索词只搜原文，完全不用故事模型，再核对原文
 * 用法：node impact.mjs <做法> <第几遍> [故事模型名]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { askJson, chapters, paraText, pool, showChapter, STORY_DIR, usage } from "./lib.mjs";
const { CASES } = await import(`./gold${process.env.GOLD ?? ""}.mjs`);

const [arm, run, modelName = "A"] = process.argv.slice(2);
const story = ["full", "keyword"].includes(arm) ? { items: [] } : JSON.parse(readFileSync(`${STORY_DIR}/story-${modelName}.json`)), items = story.items, elements = story.elements ?? [];
const byId = new Map(items.map((f) => [f.id, f]));
const dependents = new Map();
for (const f of items) for (const d of f.deps) (dependents.get(d.ref) ?? dependents.set(d.ref, []).get(d.ref)).push(f.id);

const TASK = `作者想改动小说的一处内容，请找出全书其他地方有哪些会因此受影响。
- direct：原文明写的内容不再成立，必须跟着改。例如人物引用了一条他已无从得知的信息，或提到已不存在的物件。
- indirect：原文仍说得通，但推理基础、动机或铺垫变弱，改不改由作者决定。
要求：
1. 要找全。漏掉一处，作者会误以为改完就安全了。逐章检查，尤其是后文顺带一提的地方。
2. 不要凑数。只是主题相近、情绪相关、同一个人物出场，不算受影响。没有影响就返回空数组。
3. 改动本身所在的段落不用列。同一章里几处不同的影响要分开列。`;
const OUT_PARAS = `只返回 JSON：{"impacts":[{"paras":["章-段"],"level":"direct","why":"一句话理由"}]}`;
const checkParas = (v) => !Array.isArray(v.impacts) ? "缺 impacts"
  : v.impacts.flatMap((i) => i.paras ?? ["空"]).filter((p) => !paraText.has(p)).map((p) => `段落编号 ${p} 不存在`)[0] ?? null;

const fullText = chapters.map(showChapter).join("\n\n");
const modelText = items.map((f) => `${f.id} [${f.type}] ${f.text}${f.deps.length ? `（依赖 ${f.deps.map((d) => d.ref).join("、")}）` : ""}`).join("\n");

const viaFull = async (c) => (await askJson(TASK + "\n" + OUT_PARAS, `【全书】\n${fullText}\n\n【改动】${c.ask}`, checkParas)).impacts;

async function pickItems(c) {
  const r = await askJson(
    `${TASK}\n你看到的不是原文，而是全书的故事模型：每行一条内容，附它依赖的条目。沿依赖关系往后追，也要检查没有标依赖但内容相关的条目。
只返回 JSON：{"changed":["被改动的条目编号"],"impacts":[{"ids":["受影响的条目编号"],"level":"direct","why":"一句话理由"}]}`,
    `【故事模型】\n${modelText}\n\n【改动】${c.ask}`,
    (v) => !Array.isArray(v.impacts) ? "缺 impacts" : [...(v.changed ?? []), ...v.impacts.flatMap((i) => i.ids ?? ["空"])].filter((x) => !byId.has(x)).map((x) => `条目 ${x} 不存在`)[0] ?? null);
  return { changed: r.changed ?? [], impacts: r.impacts };
}
const toParas = (ids) => [...new Set(ids.flatMap((x) => byId.get(x).paras))];

const viaModel = async (c) => (await pickItems(c)).impacts.map((i) => ({ paras: toParas(i.ids), level: i.level, why: i.why }));

async function viaVerify(c) {
  const p = await pickItems(c);
  const ids = new Set(p.impacts.flatMap((i) => i.ids));
  // 模型漏掉、但依赖图上直接挂在“被改条目 / 已选条目”下面的，也拿来核对
  for (const x of [...p.changed, ...ids]) for (const y of dependents.get(x) ?? []) ids.add(y);
  return checkAgainstText(c, ids);
}

/** 只看改动说明和被改段落上的条目，不看其余内容 */
async function viaGraph(c, useModel = true, depsOnly = false) {
  const own = !useModel ? [] : items.filter((f) => f.paras.some((p) => c.change.includes(p)));
  const closure = (start) => { const seen = new Set(start); let fr = [...seen];
    while (fr.length) { fr = [...new Set(fr.flatMap((x) => dependents.get(x) ?? []))].filter((x) => !seen.has(x)); fr.forEach((x) => seen.add(x)); } return seen; };
  if (depsOnly && own.length) return checkAgainstText(c, closure(own.map((f) => f.id)));
  const r = await askJson(
    `作者要改动小说的一处内容。请给出检索词，用来在全书的内容条目里查出所有可能提到它的地方。
检索词要短（2-4 字），用原文可能出现的说法，包括物件、部位、数字、称呼、动作的不同叫法；不要给主角姓名这类到处都是的词。最多 12 个。
只返回 JSON：{"terms":["…"]}`,
    `【改动】${c.ask}

【被改动处已登记的内容】
${own.map((f) => f.text).join("\n") || "（设定层面的改动）"}`,
    (v) => (Array.isArray(v.terms) && v.terms.length ? null : "缺 terms"));
  const hit = (t) => r.terms.some((k) => k.length >= 2 && t.includes(k));
  if (!useModel) return checkParasAgainstText(c, [...paraText.keys()].filter((p) => hit(paraText.get(p))));
  if (depsOnly) return checkAgainstText(c, items.filter((f) => hit(f.text)).map((f) => f.id));
  const seeds = new Set([...own, ...items.filter((f) => hit(f.text) || f.paras.some((p) => hit(paraText.get(p))))].map((f) => f.id));
  const ids = new Set(seeds);
  // 被改条目的下游追两层，检索命中的只追一层
  let front = own.map((f) => f.id);
  for (let k = 0; k < 2; k++) { front = front.flatMap((x) => dependents.get(x) ?? []); front.forEach((x) => ids.add(x)); }
  for (const x of seeds) for (const y of dependents.get(x) ?? []) ids.add(y);
  return checkAgainstText(c, ids);
}

/* ---------- v2 ---------- */
const grams = (t) => { const h = t.replace(/[^\p{Script=Han}\w]/gu, ""), g = new Set(); for (let i = 0; i < h.length - 1; i++) g.add(h.slice(i, i + 2)); return g; };
const elAt = new Map(); for (const e of elements) for (const p of e.paras) (elAt.get(p) ?? elAt.set(p, []).get(p)).push(e);
const elGrams = new Map(elements.map((e) => [e.id, grams([e.name, ...e.aliases, e.note].join("，"))]));
const lead = [...elements].filter((e) => e.kind === "person").sort((a, b) => b.paras.length - a.paras.length)[0]?.id; // 主角到处都是，标注没有信息量
const people = (p) => (elAt.get(p) ?? []).filter((e) => e.kind === "person" && e.id !== lead).map((e) => e.name);

async function viaV2(c) {
  const q = grams(c.ask + c.change.map((p) => paraText.get(p)).join(""));
  const rank = (e) => [...elGrams.get(e.id)].filter((g) => q.has(g)).length;
  const here = new Set(c.change.flatMap((p) => (elAt.get(p) ?? []).map((e) => e.id)));
  const cand = elements.map((e) => [e, rank(e) + (here.has(e.id) ? 2 : 0)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 40).map((x) => x[0]);
  const ok = new Set(cand.map((e) => e.id));
  const r = await askJson(
    `作者要改动小说的一处内容。下面是小说的固定条目（人物、物件、特征、规矩、往事）。请选出**本身被这次改动取消或改变**的条目：以后凡是提到它的地方都需要检查。
只是同时在场、或改动没有触及其本身的，不要选。人物本身没有被改名、删除或整体改写时，不选人物，只选他被改动的那个特征或物件。没有就返回空数组。
只返回 JSON：{"changed":["E1"]}`,
    `【改动】${c.ask}\n\n【条目】\n${cand.map((e) => `${e.id} [${e.kind}] ${e.name}（${e.aliases.slice(0, 6).join("、")}）${e.note}`).join("\n")}`,
    (v) => (Array.isArray(v.changed) ? null : "缺 changed"));
  const picked = elements.filter((e) => ok.has(e.id) && r.changed.includes(e.id));
  const ids = new Set(items.filter((f) => f.paras.some((p) => c.change.includes(p))).map((f) => f.id));
  const weakOnce = (x) => items.filter((f) => f.deps.some((d) => d.ref === x && d.strong === false)).map((f) => f.id);
  const strongOf = (x) => items.filter((f) => f.deps.some((d) => d.ref === x && d.strong !== false)).map((f) => f.id);
  // 强依赖一直追，弱依赖只追一层
  let front = [...ids];
  while (front.length) { front = [...new Set(front.flatMap(strongOf))].filter((x) => !ids.has(x)); front.forEach((x) => ids.add(x)); }
  for (const x of [...ids]) weakOnce(x).forEach((y) => ids.add(y));
  picks[c.id] = picked.map((e) => e.name);
  return checkParasAgainstText(c, [...toParas([...ids]), ...picked.flatMap((e) => e.paras)], true);
}
const picks = {};

const candidateSizes = [], perCase = {};
const checkAgainstText = (c, ids) => checkParasAgainstText(c, toParas([...ids]));
async function checkParasAgainstText(c, paras, annotate = false) {
  const who = (x) => (annotate && people(x).length ? `（涉及：${people(x).join("、")}）` : "");
  const near = new Set();
  for (const para of paras) {
    const [ch, k] = para.split("-").map(Number);
    for (const q of [k - 1, k, k + 1]) if (paraText.has(`${ch}-${q}`)) near.add(`${ch}-${q}`);
  }
  candidateSizes.push(near.size); perCase[c.id] = [...near];
  if (!near.size) return [];
  const ordered = [...paraText.keys()].filter((x) => near.has(x));
  const gist = (x) => (annotate ? items.filter((f) => f.paras[0] === x && ["reason", "echo", "claim", "learn"].includes(f.type)).map((f) => `\n    〔含义：${f.text}〕`).join("") : "");
  // annotate（v2）时分小批核对：批次大小固定，篇幅再长也不会让单次核对变得草率
  const size = annotate ? 150 : Infinity, batches = [];
  for (let k = 0; k < ordered.length; k += size) batches.push(ordered.slice(k, k + size));
  const out = await Promise.all(batches.map((b) => askJson(
    `${TASK}\n下面是初步筛出的候选段落原文（不是全书）。请逐段核对，只保留确实受影响的，理由必须能从该段原文看出来。${annotate ? "〔含义〕是读全章后的解读，用来弄清代词和暗指是谁，不能代替原文作证据。" : ""}\n${OUT_PARAS}`,
    `【改动】${c.ask}\n\n【被改动的原文】\n${c.change.map((x) => `[${x}] ${paraText.get(x)}`).join("\n") || "（设定层面的改动，见上）"}\n\n【候选段落】\n${b.map((x) => `[${x}]${who(x)} ${paraText.get(x)}${gist(x)}`).join("\n")}`, checkParas)));
  const r = { impacts: out.flatMap((o) => o.impacts) };
  return r.impacts;
}

const fn = { v2: viaV2, full: viaFull, model: viaModel, verify: viaVerify, graph: (c) => viaGraph(c), deps: (c) => viaGraph(c, true, true), keyword: (c) => viaGraph(c, false) }[arm];
const t0 = Date.now();
const results = await pool(CASES.map((c) => async () => {
  try { return { id: c.id, impacts: await fn(c) }; } catch (e) { return { id: c.id, error: String(e.message).slice(0, 200), impacts: [] }; }
}), 5);
const OUT = process.env.GOLD === "4" ? "out/chap4" : process.env.GOLD === "3" ? "out/long" : process.env.GOLD === "2" ? "out/holdout" : "out";
const suffix = arm === "full" || arm === "keyword" ? "" : `@${modelName}`;
const avgCandidates = candidateSizes.length ? Math.round(candidateSizes.reduce((a, b) => a + b, 0) / candidateSizes.length) : null;
writeFileSync(`${OUT}/${arm}${suffix}-${run}.json`, JSON.stringify({ arm, run, modelName, avgCandidates, candidates: perCase, picks, usage, seconds: (Date.now() - t0) / 1000, results }, null, 1));
console.log(arm, run, `${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify(usage), "平均候选段落", avgCandidates, "失败", results.filter((r) => r.error).map((r) => r.id + r.error));
