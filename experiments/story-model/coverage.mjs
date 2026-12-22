/** 候选范围里有没有包含标准答案，以及要读多少段。纯计算，不调模型。 */
import { existsSync, readFileSync } from "node:fs";
import { CASES } from "./gold.mjs";
import { paraText } from "./lib.mjs";
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
for (const f of ["keyword-1", "keyword-2", "graph@A-1", "graph@B-1", "graph@B-2", "deps@A-1", "deps@B-1"]) {
  if (!existsSync(`out/${f}.json`)) continue; const j = JSON.parse(readFileSync(`out/${f}.json`)); if (!j.candidates) continue;
  let n = 0, k = 0; for (const c of CASES) { const s = new Set(j.candidates[c.id] ?? []); n += c.direct.length; k += c.direct.filter((g) => g.some((p) => s.has(p))).length; }
  const sz = CASES.map((c) => (j.candidates[c.id] ?? []).length);
  console.log(f, `候选含答案 ${k}/${n}`, "段数中位", med(sz), "最大", Math.max(...sz), "/", paraText.size);
}
for (const m of ["A", "B"]) { if (!existsSync(`out/story-${m}.json`)) continue;
  const items = JSON.parse(readFileSync(`out/story-${m}.json`)).items, down = new Map();
  for (const f of items) for (const d of f.deps) (down.get(d.ref) ?? down.set(d.ref, []).get(d.ref)).push(f.id);
  const by = new Map(items.map((f) => [f.id, f]));
  for (const hops of [1, 2, 4, 99]) { let n = 0, k = 0; const sz = [];
    for (const c of CASES.filter((c) => c.change.length)) { const seen = new Set(items.filter((f) => f.paras.some((p) => c.change.includes(p))).map((f) => f.id)); let fr = [...seen];
      for (let h = 0; h < hops && fr.length; h++) { fr = fr.flatMap((x) => down.get(x) ?? []).filter((x) => !seen.has(x)); fr.forEach((x) => seen.add(x)); }
      const s = new Set([...seen].flatMap((x) => by.get(x).paras)); sz.push(s.size); n += c.direct.length; k += c.direct.filter((g) => g.some((p) => s.has(p))).length; }
    console.log(`故事模型${m} 只沿依赖追 ${hops} 层：候选含答案 ${k}/${n}`, "段数中位", med(sz), "最大", Math.max(...sz)); } }
