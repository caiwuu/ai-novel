/**
 * 第二版提取。每章的输入量有上限，不随全书变长：
 *   1 读章   各章独立并行：内容条目 + 本章提到的人/物/设定（含代称）出现在哪些段落
 *   2 归并   逐章把本章的人/物/设定并入全书固定条目；只对照检索出的候选
 *   3 连线   各章并行：给本章条目检索相关的前文条目，判断依赖
 */
import { writeFileSync } from "node:fs";
import { askJson, chapters, paraText, pool, showChapter, usage, MODEL, THINKING } from "./lib.mjs";

const tag = process.argv[2] ?? "C";
const MAX_ELEMENTS = 40, MAX_PRIOR = 90, PER_ITEM = 8;
const t0 = Date.now(), sec = () => Math.round((Date.now() - t0) / 1000);
const sizes = { merge: [], link: [] };

/* ---------- 检索：二字片段 + 稀有度 ---------- */
const grams = (t) => { const s = t.replace(/[^\p{Script=Han}\w]/gu, ""), g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
function makeIdf(sets) { const df = new Map(); for (const s of sets) for (const g of s) df.set(g, (df.get(g) ?? 0) + 1); return (g) => Math.log(1 + sets.length / (df.get(g) ?? 1)); }
const overlap = (a, b, idf) => { let x = 0; for (const g of a) if (b.has(g)) x += idf(g); return x; };

/* ---------- 1 读章 ---------- */
const READ = `你为长篇小说建立“故事模型”，用途是：作者以后修改任何一处时，能查出哪里会受影响。请读这一章，登记两类内容。

一、elements：本章提到的、可以被单独改掉的固定内容。kind 取：
- person 人物　object 物件　place 地点　group 势力　
- trait 某人或某物的固定特征（年龄、伤病、外貌、习惯动作、技能、身份、常年状态）
- rule 规矩、传说、自然规律　past 过去发生的事
name 用能独立看懂的叫法（“某某的左腿旧伤”，不要只写“旧伤”）；aliases 写本章用过的其他叫法；note 一句话说明；
paras 列出本章每一个提到它的段落，包括用“那东西”“他”“老毛病”等代称提到的，以及一笔带过的。人物只在被谈论、被称呼或有关键动作时列，不必每段都列。

二、items：本章的内容条目，一条是一个可以被单独修改的内容。type 取：
event 发生的事 / setting 属性或状态 / claim 某人说的断言（写明谁说的）/ learn 某人得知某信息 / reason 某人的推断、怀疑或决定 / echo 回应、反驳、引用前面的话或事 / wording 依赖具体字面的地方（姓名字形、双关）
text 用一句话写清，主语用全名；如果这句话暗指某人某事，写明指的是谁、什么事。
paras 是所在段落；deps 是本章内它依赖的条目的 n（那一条被改掉，本条就说不通或失去来由）。一段里包含几件事就拆成几条。

只返回 JSON：{"elements":[{"name":"…","kind":"object","aliases":[],"note":"…","paras":["章-段"]}],"items":[{"n":1,"type":"event","text":"…","paras":["章-段"],"deps":[]}]}`;

const read = await pool(chapters.map((c) => () => askJson(READ, showChapter(c), (v) => {
  if (!Array.isArray(v.items) || !v.items.length || !Array.isArray(v.elements)) return "缺 items 或 elements";
  for (const it of [...v.items, ...v.elements]) {
    if (!Array.isArray(it.paras) || !it.paras.length) return `「${it.name ?? it.text}」缺 paras`;
    const bad = it.paras.find((p) => !paraText.has(p) || !p.startsWith(`${c.n}-`)); if (bad) return `段落 ${bad} 不在本章`;
  }
  return null;
})), 7);
console.log(tag, `读章 ${sec()}s`);

const items = [];
chapters.forEach((c, k) => read[k].items.forEach((it) => items.push({ id: `F${c.n}-${it.n}`, ch: c.n, type: it.type, text: it.text, paras: it.paras,
  deps: (it.deps ?? []).map((n) => ({ ref: `F${c.n}-${String(n).replace(/^本/, "")}`, strong: true })) })));
{ const ok = new Set(items.map((f) => f.id)); for (const f of items) f.deps = f.deps.filter((d) => ok.has(d.ref) && d.ref !== f.id); }

/* ---------- 2 归并 ---------- */
const MERGE = `你维护一部长篇小说的固定条目表（人物、物件、特征、规矩等）。给你表中可能相关的旧条目，和新一章里读到的条目。判断每个新条目与哪个旧条目是同一个东西。
同一个东西的不同叫法要合并；相似但不同的（例如两个人各有一只的同款物件、某人和某人的特征）不要合并。拿不准就不合并。
只返回 JSON：{"same":[{"new":1,"old":"E3"}]}，只列出能合并的。`;
const elements = [];
for (let k = 0; k < chapters.length; k++) {
  const local = read[k].elements;
  const eg = elements.map((e) => grams([e.name, ...e.aliases, e.note].join("，"))), idf = makeIdf(eg.length ? eg : [new Set()]);
  const best = new Map();
  for (const l of local) { const g = grams([l.name, ...(l.aliases ?? []), l.note ?? ""].join("，"));
    elements.map((e, i) => [i, overlap(g, eg[i], idf)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 5).forEach(([i, s]) => best.set(i, Math.max(best.get(i) ?? 0, s))); }
  const cand = [...best].sort((a, b) => b[1] - a[1]).slice(0, MAX_ELEMENTS).map(([i]) => elements[i]);
  let same = new Map();
  if (cand.length) {
    const u = `【旧条目】\n${cand.map((e) => `${e.id} [${e.kind}] ${e.name}（${e.aliases.join("、")}）${e.note}`).join("\n")}\n\n【新条目】\n${local.map((l, i) => `${i + 1} [${l.kind}] ${l.name}（${(l.aliases ?? []).join("、")}）${l.note ?? ""}`).join("\n")}`;
    sizes.merge.push(u.length);
    const ids = new Set(cand.map((e) => e.id));
    const r = await askJson(MERGE, u, (v) => (Array.isArray(v.same) ? null : "缺 same"));
    same = new Map(r.same.filter((s) => ids.has(s.old)).map((s) => [Number(s.new), s.old]));
  }
  local.forEach((l, i) => {
    let e = elements.find((x) => x.id === same.get(i + 1));
    if (!e) elements.push((e = { id: `E${elements.length + 1}`, kind: l.kind, name: l.name, aliases: [], note: l.note ?? "", paras: [] }));
    e.aliases = [...new Set([...e.aliases, ...(l.aliases ?? []), l.name])].filter((a) => a !== e.name);
    e.paras = [...new Set([...e.paras, ...l.paras])];
  });
}
console.log(tag, `归并 ${sec()}s，条目 ${elements.length}`);

/* ---------- 3 连线 ---------- */
const at = new Map(); for (const e of elements) for (const p of e.paras) (at.get(p) ?? at.set(p, []).get(p)).push(e.id);
for (const f of items) f.els = [...new Set(f.paras.flatMap((p) => at.get(p) ?? []))];
const elIdf = makeIdf(items.map((f) => new Set(f.els))), fg = new Map(items.map((f) => [f.id, grams(f.text)])), gIdf = makeIdf([...fg.values()]);
const LINK = `你为长篇小说标注前因后果。给你前文的内容条目，和新一章的条目。请为新条目找出它依赖的前文条目。
- strong：前文那条若被改掉或删掉，新条目就说不通。例如引用了从那里得知的信息、回应了那次对话、使用了那时得到的东西、按那时的特征描写。
- weak：仍说得通，但动机、铺垫或呼应变弱。
重点检查：一笔带过的旧信息、对前文某句话或某次提议的回应、一条里同时用到的多个旧信息（每个来源都要连）。
只是同一人物、同一主题，不算依赖。
只返回 JSON：{"links":[{"item":"新条目编号","ref":"前文条目编号","strength":"strong"}]}`;
await pool(chapters.slice(1).map((c) => async () => {
  const cur = items.filter((f) => f.ch === c.n), prior = items.filter((f) => f.ch < c.n), score = new Map();
  for (const f of cur) prior.map((p) => [p.id, overlap(fg.get(f.id), fg.get(p.id), gIdf) + f.els.reduce((s, e) => s + (p.els.includes(e) ? elIdf(e) : 0), 0)])
    .sort((a, b) => b[1] - a[1]).slice(0, PER_ITEM).forEach(([id, s]) => score.set(id, Math.max(score.get(id) ?? 0, s)));
  const keep = new Set([...score].sort((a, b) => b[1] - a[1]).slice(0, MAX_PRIOR).map((x) => x[0])), pr = prior.filter((p) => keep.has(p.id));
  const u = `【前文条目】\n${pr.map((f) => `${f.id} ${f.text}`).join("\n")}\n\n【第${c.n}章的新条目】\n${cur.map((f) => `${f.id} ${f.text}`).join("\n")}`;
  sizes.link.push(u.length);
  const r = await askJson(LINK, u, (v) => (Array.isArray(v.links) ? null : "缺 links")), ci = new Map(cur.map((f) => [f.id, f]));
  for (const l of r.links) if (ci.has(l.item) && keep.has(l.ref)) ci.get(l.item).deps.push({ ref: l.ref, strong: l.strength !== "weak" });
}), 7);

const cross = items.flatMap((f) => f.deps.filter((d) => !d.ref.startsWith(`F${f.ch}-`)));
const stats = { version: 2, model: MODEL, thinking: THINKING, seconds: sec(), items: items.length, elements: elements.length,
  covered: `${new Set([...items, ...elements].flatMap((f) => f.paras)).size}/${paraText.size}`, crossStrong: cross.filter((d) => d.strong).length, crossWeak: cross.filter((d) => !d.strong).length,
  inputChars: sizes, usage };
writeFileSync(`out/story-${tag}.json`, JSON.stringify({ stats, elements, items }, null, 1));
console.log(tag, stats);
