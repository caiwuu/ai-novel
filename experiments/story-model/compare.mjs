/** 同题同口径：只算有明确改动段落的案例，候选都含前后各一段。 */
import { existsSync, readFileSync } from "node:fs";
const { CASES } = await import(`./gold${process.env.GOLD ?? ""}.mjs`);
const L = CASES.filter((c) => process.env.ALL || c.change.length), med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
for (const arm of ["keyword", "deps@A", "deps@B", "v2@C", "v2@D", "deps@E", "deps@F", "deps@L1", "deps@L2"]) for (const r of [1, 2, 3]) {
  const f = `${process.env.GOLD === "3" ? "out/long" : process.env.GOLD === "2" ? "out/holdout" : "out"}/${arm}-${r}.json`; if (!existsSync(f)) continue; const j = JSON.parse(readFileSync(f));
  const sz = L.map((c) => (j.candidates[c.id] ?? []).length); let k = 0, n = 0;
  for (const c of L) { const s = new Set(j.candidates[c.id] ?? []); n += c.direct.length; k += c.direct.filter((g) => g.some((p) => s.has(p))).length; }
  console.log(arm, r, `候选含答案 ${k}/${n}`, "中位", med(sz), "合计", sz.reduce((a, b) => a + b), "｜逐题", sz.join(" "));
}
