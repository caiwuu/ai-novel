/** 逐章提取故事模型。读第 N 章时只能看到前面章节已提取的条目，看不到前文原文，更看不到后文。 */
import { writeFileSync } from "node:fs";
import { askJson, chapters, paraText, showChapter, usage, MODEL, THINKING } from "./lib.mjs";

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

const model = [];
const dropped = { deps: 0 };
for (const c of chapters) {
  const prior = model.length ? model.map((f) => `${f.id} [${f.type}] ${f.text}`).join("\n") : "（无，这是第一章）";
  const r = await askJson(SYSTEM, `【已登记条目】\n${prior}\n\n${showChapter(c)}`, (v) => {
    if (!Array.isArray(v.items) || !v.items.length) return "items 为空";
    for (const it of v.items) {
      if (!it.text || !Array.isArray(it.paras) || !it.paras.length) return `第 ${it.n} 条缺 text 或 paras`;
      const bad = it.paras.find((p) => !paraText.has(p) || !p.startsWith(`${c.n}-`));
      if (bad) return `段落编号 ${bad} 不在本章`;
    }
    return null;
  });
  const known = new Set([...model.map((f) => f.id), ...r.items.map((it) => `F${c.n}-${it.n}`)]);
  for (const it of r.items) {
    const id = `F${c.n}-${it.n}`;
    const deps = (it.deps ?? []).map((d) => ({ ref: String(d.ref).replace(/^本/, `F${c.n}-`), why: d.why ?? "" }))
      .filter((d) => (known.has(d.ref) && d.ref !== id ? true : (dropped.deps++, false)));
    model.push({ id, ch: c.n, type: it.type, text: it.text, paras: it.paras, deps });
  }
  console.log(`第${c.n}章 ${r.items.length} 条`);
}
const covered = new Set(model.flatMap((f) => f.paras)).size;
const cross = model.flatMap((f) => f.deps.filter((d) => !d.ref.startsWith(`F${f.ch}-`))).length;
const stats = { model: MODEL, thinking: THINKING, items: model.length, covered: `${covered}/${paraText.size}`, crossDeps: cross, droppedDeps: dropped.deps, usage };
const tag = process.argv[2] ?? "A";
writeFileSync(`out/story-${tag}.json`, JSON.stringify({ stats, items: model }, null, 1));
console.log(stats);
