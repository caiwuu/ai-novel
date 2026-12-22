/** 逐题看漏在哪一步：没进候选（定位）还是进了候选没报（核对）；并检查两种找法合起来能覆盖多少 */
import { readFileSync } from "node:fs";
import { STORY_DIR } from "./lib.mjs";
const { CASES } = await import(`./gold${process.env.GOLD ?? ""}.mjs`);
const J = (f) => JSON.parse(readFileSync(`${STORY_DIR}/${f}.json`));
const arms = process.argv[2].split(","); let U = 0, N = 0;
const runs = arms.map((a) => [1, 2, 3].map((r) => J(`${a}-${r}`)));
for (const c of CASES) {
  const cols = arms.map((a, k) => { const cand = new Set(runs[k][0].candidates[c.id] ?? []), isFull = a === "full";
    const loc = c.direct.filter((g) => isFull || g.some((p) => cand.has(p))).length;
    const f = runs[k].map((j) => { const s = new Set(j.results.find((r) => r.id === c.id).impacts.flatMap((i) => i.paras)); return c.direct.filter((g) => g.some((p) => s.has(p))).length; });
    return `${a}: 候选${isFull ? "全书" : cand.size} 进候选${loc} 报出${f.join("/")}`; });
  const u = new Set(runs.flatMap((r) => r[0].candidates[c.id] ?? [])), k = c.direct.filter((g) => g.some((p) => u.has(p))).length; U += k; N += c.direct.length;
  console.log(c.id, `应${c.direct.length}`, cols.join(" ｜ "), "合并候选", u.size, "含", k);
}
console.log("合并候选含答案", U, "/", N);
