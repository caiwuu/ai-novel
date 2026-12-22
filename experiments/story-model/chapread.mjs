/**
 * 逐章直读：把改动和每一章原文分别交给模型判断，各章并行，不需要故事模型。
 *   bare   每章只给：改动说明 + 被改原文 + 本章原文
 *   plan   另附全书梗概（每章一小段，预先生成一次），并先根据梗概推演“改动后哪些事实不再成立”，再带着这份推演逐章读
 *   plan2  plan 的结果再按章复核一遍，去掉站不住的
 * 用法：GOLD=3 BOOK=… node chapread.mjs <做法> <第几遍>
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { askJson, chapters, paraText, pool, showChapter, usage } from "./lib.mjs";
const G = process.env.GOLD ?? "", { CASES } = await import(`./gold${G}.mjs`);
const [arm, run] = process.argv.slice(2), OUT = `out/chap${G}`; mkdirSync(OUT, { recursive: true });
const N = Number(process.env.CONC ?? 12);

const BRIEF = `out/brief-${process.env.BOOK ? "long" : "demo"}.json`;
if (!existsSync(BRIEF)) {
  const b = await pool(chapters.map((c) => () => askJson(
    `为长篇小说写一章的梗概，供以后查“改动一处会影响哪里”。写明：发生了什么、谁对谁说了或隐瞒了什么、谁得知了什么、关键物件和数字、人物的关系与别称。全用真名，不用代词，250 字以内。只返回 JSON：{"brief":"…"}`,
    showChapter(c), (v) => (v.brief ? null : "缺 brief"))), 12);
  writeFileSync(BRIEF, JSON.stringify(chapters.map((c, i) => ({ n: c.n, brief: b[i].brief })), null, 1));
}
const brief = JSON.parse(readFileSync(BRIEF, "utf8")).map((x) => `第${x.n}章：${x.brief}`).join("\n");

const changed = (c) => `【改动】${c.ask}\n\n【被改动的原文】\n${c.change.map((x) => `[${x}] ${paraText.get(x)}`).join("\n") || "（设定层面的改动，没有单独的段落）"}`;
const RULES = `作者想改动小说的一处内容。下面给你小说的其中一章，请找出**这一章里**哪些段落会因此受影响。
- direct：原文明写的内容与改动后的事实矛盾，必须跟着改。例如人物引用、转述、回想了已经没有发生的事，提到已不存在的物件或关系，或某个情节只有靠原来的内容才能发生。
- indirect：原文仍说得通，但推理基础、动机或铺垫变弱，改不改由作者决定。
要求：
1. 逐段检查，顺带一提的半句话也算，用代称、绰号、转述提到的也算。
2. 不要凑数。大多数章节完全不受影响，这时返回空数组。只是主题相近、同一个人物出场、或只是整个故事的大背景，不算受影响。
3. 改动发生之前的情节，除非原文与改动直接矛盾，不受影响。改动没有提到的内容一律视为照旧。
4. 改动本身所在的段落不用列。几处不同的影响要分开列，不要把连续很多段合成一条。
只返回 JSON：{"impacts":[{"paras":["章-段"],"level":"direct","quote":"该段中不再成立的原话","why":"一句话理由"}]}`;

const plan = async (c) => (await askJson(
  `作者想改动长篇小说的一处内容。请根据全书梗概推演：改动之后，哪些原有的事实不再成立？后文会在哪些情形下再提到或依赖这些事实（包括代称、转述、回想、供词、书信、计策的后续）？
只推演由这次改动必然造成的，不要假设作者还会改别的；不受影响的内容要明确写成“照旧”，以免误伤。
只返回 JSON：{"gone":["不再成立的事实"],"mentions":["后文可能怎样提到它"],"keep":["容易误判、其实照旧的内容"]}`,
  `【全书梗概】\n${brief}\n\n${changed(c)}`, (v) => (Array.isArray(v.gone) && Array.isArray(v.mentions) ? null : "缺 gone 或 mentions")));

const check = (ch) => (v) => !Array.isArray(v.impacts) ? "缺 impacts"
  : v.impacts.some((i) => !Array.isArray(i.paras) || !i.paras.length) ? "有一条缺 paras"
  : v.impacts.flatMap((i) => i.paras).filter((p) => !paraText.has(p) || !p.startsWith(`${ch.n}-`)).map((p) => `段落 ${p} 不在本章`)[0] ?? null;

const t0 = Date.now(), plans = {};
if (arm !== "bare") { const r = await pool(CASES.map((c) => () => plan(c)), N); CASES.forEach((c, i) => (plans[c.id] = r[i])); }
const planText = (c) => { const p = plans[c.id]; return p ? `\n\n【推演】\n不再成立：${p.gone.join("；")}\n后文可能这样提到：${p.mentions.join("；")}\n照旧：${(p.keep ?? []).join("；")}\n（推演只作提醒，以本章原文为准，也要留意推演没想到的）` : ""; };

const jobs = CASES.flatMap((c) => chapters.map((ch) => ({ c, ch }))), failed = [];
const errors = {};
// 任何一章失败都不能当成“没影响”：退避后重试，仍失败则如实记入 failed
const res = await pool(jobs.map(({ c, ch }) => async () => {
  for (let t = 0; ; t++) {
  const user = `${changed(c)}${planText(c)}\n\n${showChapter(ch)}`;
  try {
    let im = (await askJson(RULES, user, check(ch))).impacts;
    if (arm === "plan2" && im.length) {
      const v = await askJson(
        `作者想改动小说的一处内容，已初步列出某一章里可能受影响的地方。请逐条复核：假设改动已经生效、其余一切照旧，读者读到这一段会不会发现矛盾？
direct = 会，必须改；indirect = 不矛盾但依据变弱；none = 不受影响。理由牵强、或只是提到同一人物、同一案件的，判 none。
只返回 JSON：{"verdicts":[{"i":1,"level":"direct"}]}，每条都要有。`,
        `${user}\n\n【待复核】\n${im.map((x, i) => `${i + 1}. [${x.paras.join("、")}] ${x.why}`).join("\n")}`,
        (v) => (Array.isArray(v.verdicts) && v.verdicts.length === im.length ? null : `verdicts 应有 ${im.length} 条`));
      im = im.map((x, i) => ({ ...x, level: v.verdicts.find((y) => y.i === i + 1)?.level ?? x.level })).filter((x) => x.level !== "none");
    }
    return im;
  } catch (e) {
    const m = String(e.message).slice(0, 90); errors[m] = (errors[m] ?? 0) + 1;
    if (t >= 4) { failed.push(`${c.id}/第${ch.n}章`); return []; }
    await new Promise((ok) => setTimeout(ok, 3000 * (t + 1) * (1 + Math.random())));
  }
  }
}), N);
const results = CASES.map((c) => ({ id: c.id, impacts: jobs.flatMap((j, i) => (j.c === c ? res[i] : [])) }));
writeFileSync(`${OUT}/${arm}-${run}.json`, JSON.stringify({ arm, run, usage, failed, errors, seconds: (Date.now() - t0) / 1000, plans, results }, null, 1));
console.log(arm, run, `${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify(usage), "失败", failed.join(" ") || "无", errors);
