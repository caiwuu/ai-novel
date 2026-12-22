/**
 * 用产品接口（而不是实验脚本）答标准答案里的题，结果写成 score.mjs 能读的格式。
 *   WORK=<作品 id> GOLD=2 node product.mjs located|ask [题数]
 * located = 带上被改的段落；ask = 只给一句话（作者最可能的用法）
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chapters, paraText } from "./lib.mjs";
const B = process.env.B ?? "http://localhost:4000/api/v1", W = process.env.WORK, mode = process.argv[2];
const { CASES } = await import(`./gold${process.env.GOLD ?? ""}.mjs`);
const api = async (p, body) => {
  const r = await fetch(B + p, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j;
};
const list = (await api(`/works/${W}/chapters`)).chapters, byNo = new Map(list.map((c) => [c.number, c.id]));
// 产品切出来的段落必须和标准答案的编号逐段一致，否则分数没有意义
for (const c of chapters) {
  const { paragraphs } = await api(`/chapters/${byNo.get(c.n)}/paragraphs`);
  paragraphs.forEach((t, i) => { if (paraText.get(`${c.n}-${i + 1}`)?.trim() !== t) throw new Error(`段落对不上 ${c.n}-${i + 1}`); });
  if (paragraphs.length !== c.paras.length) throw new Error(`第${c.n}章段数不同`);
}
const results = [], secs = [], cases = CASES.slice(0, Number(process.argv[3] ?? 99));
await Promise.all(cases.map(async (c) => {
  // 产品一次只能选一章里的段落；改动跨章时取第一章的
  const n = c.change.length ? Number(c.change[0].split("-")[0]) : 0;
  const at = mode === "located" && n ? { chapterId: byNo.get(n), paragraphs: c.change.filter((p) => p.startsWith(`${n}-`)).map((p) => Number(p.split("-")[1]) - 1) } : {};
  const { id } = await api(`/works/${W}/impact`, { ask: c.ask, ...at });
  let d; do { await new Promise((r) => setTimeout(r, 1500)); d = await api(`/impact/${id}`); } while (["pending", "running"].includes(d.status));
  if (d.status !== "succeeded") throw new Error(`${c.id} ${d.status} ${JSON.stringify(d.error)}`);
  if (d.output.failedChapters.length) console.log(c.id, "有章没读成", d.output.failedChapters.map((x) => x.chapterNumber));
  results.push({ id: c.id, taskId: id, impacts: d.output.items.map((i) => ({ paras: i.paragraphs.map((p) => `${i.chapterNumber}-${p.index + 1}`), level: i.level, quote: i.quote, why: i.why })) });
}));
mkdirSync("out/product", { recursive: true });
writeFileSync(`out/product/${mode}${process.env.GOLD ?? ""}-1.json`, JSON.stringify({ results }, null, 1));
console.log(mode, "完成", results.length);
