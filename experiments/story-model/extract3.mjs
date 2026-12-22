/**
 * 第三版提取 = 第一版的读法与提示词原样不动，只把“带上全部前文条目”换成“带上检索出的相关条目”，
 * 每章输入有上限（MAX_PRIOR 条），不随全书变长。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { askJson, chapters, paraText, showChapter, usage, MODEL, STORY_DIR, THINKING } from "./lib.mjs";

const SYSTEM = `你为长篇小说建立“故事模型”，用途是：作者以后修改任何一处时，能查出全书哪里会受影响。
你会拿到前面章节已经登记的条目，以及本章带段落编号的正文。请登记本章的条目。

一条 = 一个可以被单独修改的故事内容，类型：
- event 发生的事
- setting 人物、物件、地点、规则的属性或状态（含外貌、伤病、归属、称呼、职业）
- claim 某人说的话中的断言（说的不一定是真的，要写明是谁说的）
- learn 某人得知或意识到某信息（写明谁、从哪里得知）
- reason 某人据已有信息作出的推断、怀疑或决定
- wording 情节依赖具体字面的地方（姓名的字形字音、双关、原话被引用）

要求：
1. 覆盖要全。顺带一提的旧设定、旧物件、旧信息再次出现，也要单独登记并连到前面的条目，这类“再次用到”最容易漏。
2. text 用一句话写清楚，主语用全名，不用代词。
3. paras 列出本条所在的全部段落编号，只能用本章的编号。
4. deps 列出本条成立所依赖的条目（可以是前面章节的，也可以是本章的）。判断标准：如果那一条被改掉或删掉，本条的文字就说不通或失去来由。写明 why。没有就给空数组。仅仅主题相近、人物相同，不算依赖。
5. 本章条目按 1、2、3 编号；引用本章条目写 "本1"，引用前文条目写它原来的编号，如 "F3-12"。

只返回 JSON：{"items":[{"n":1,"type":"event","text":"…","paras":["章-段"],"deps":[{"ref":"F1-2","why":"…"}]}]}`;

const MAX_PRIOR = 90;
const grams = (t) => { const h = t.replace(/[^\p{Script=Han}\w]/gu, ""), g = new Set(); for (let i = 0; i < h.length - 1; i++) g.add(h.slice(i, i + 2)); return g; };
/** 逐段检索，轮流取各段最相关的条目，避免一段热闹的情节占满名额 */
function relevant(c, all) {
  if (all.length <= MAX_PRIOR) return all;
  const sets = all.map((f) => grams(f.text)), df = new Map();
  for (const x of sets) for (const g of x) df.set(g, (df.get(g) ?? 0) + 1);
  const ranked = c.paras.map((p) => { const q = grams(p.t);
    return sets.map((x, i) => { let v = 0; for (const g of q) if (x.has(g)) v += Math.log(1 + all.length / df.get(g)); return [i, v]; }).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).map((x) => x[0]); });
  const keep = new Set();
  for (let k = 0; keep.size < MAX_PRIOR && ranked.some((r) => k < r.length); k++) for (const r of ranked) if (k < r.length && keep.size < MAX_PRIOR) keep.add(r[k]);
  return all.filter((_, i) => keep.has(i));
}
const priorChars = [];
const model = [];
const dropped = { deps: 0 };
// 逐章存档：长篇要跑二十多分钟，中途失败可以接着跑
const tag = process.argv[2] ?? "E", PART = `${STORY_DIR}/story-${tag}.part.json`;
let done = 0;
if (existsSync(PART)) { const s = JSON.parse(readFileSync(PART, "utf8")); model.push(...s.model); priorChars.push(...s.priorChars); Object.assign(dropped, s.dropped); Object.assign(usage, s.usage); done = s.done; }
for (const c of chapters) {
  if (c.n <= done) continue;
  const shown = relevant(c, model);
  const prior = shown.length ? shown.map((f) => `${f.id} [${f.type}] ${f.text}`).join("\n") : "（无，这是第一章）";
  priorChars.push(prior.length);
  const r = await askJson(SYSTEM, `【已登记条目】\n${prior}\n\n${showChapter(c)}`, (v) => {
    if (!Array.isArray(v.items) || !v.items.length) return "items 为空";
    for (const it of v.items) {
      if (!it.text || !Array.isArray(it.paras) || !it.paras.length) return `第 ${it.n} 条缺 text 或 paras`;
      const bad = it.paras.find((p) => !paraText.has(p) || !p.startsWith(`${c.n}-`));
      if (bad) return `段落编号 ${bad} 不在本章`;
    }
    return null;
  }, 6);
  const known = new Set([...shown.map((f) => f.id), ...r.items.map((it) => `F${c.n}-${it.n}`)]);
  for (const it of r.items) {
    const id = `F${c.n}-${it.n}`;
    const deps = (it.deps ?? []).map((d) => ({ ref: String(d.ref).replace(/^本/, `F${c.n}-`), why: d.why ?? "" }))
      .filter((d) => (known.has(d.ref) && d.ref !== id ? true : (dropped.deps++, false)));
    model.push({ id, ch: c.n, type: it.type, text: it.text, paras: it.paras, deps });
  }
  writeFileSync(PART, JSON.stringify({ done: c.n, model, priorChars, dropped, usage }));
  console.log(`第${c.n}章 ${r.items.length} 条`);
}
const covered = new Set(model.flatMap((f) => f.paras)).size;
const cross = model.flatMap((f) => f.deps.filter((d) => !d.ref.startsWith(`F${f.ch}-`))).length;
const stats = { version: 3, priorChars, model: MODEL, thinking: THINKING, items: model.length, covered: `${covered}/${paraText.size}`, crossDeps: cross, droppedDeps: dropped.deps, usage };
writeFileSync(`${STORY_DIR}/story-${tag}.json`, JSON.stringify({ stats, items: model }, null, 1));
console.log(stats);
