import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const GOLD = `gold${process.env.GOLD ?? ""}`;
const { CASES: ALL } = await import(`./${GOLD}.mjs`);
// LOCATED=1 只算有明确改动段落的案例（设定类改动没有起点段落，单独看）
const CASES = process.env.LOCATED ? ALL.filter((c) => c.change.length) : ALL;
import { paraText } from "./lib.mjs";
const arms = process.argv[2]?.split(",") ?? ["full", "model", "verify"], detail = process.argv.includes("-v");
const locked = readFileSync(`${GOLD}.sha256`, "utf8").split(" ")[0];
console.log("标准答案与锁定版本一致：", createHash("sha256").update(readFileSync(`${GOLD}.mjs`)).digest("hex") === locked);
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(0)}% (${a}/${b})` : "-");
for (const arm of arms) for (const run of [1, 2, 3]) {
  const f = `${process.env.DIR ? process.env.DIR : GOLD === "gold3" ? "out/long" : GOLD === "gold2" ? "out/holdout" : "out"}/${arm}-${run}.json`; if (!existsSync(f)) continue;
  const R = new Map(JSON.parse(readFileSync(f)).results.map((r) => [r.id, r]));
  let need = 0, found = 0, asDirect = 0, ind = 0, indF = 0, rep = 0, wrong = 0, dRep = 0, dWrong = 0; const lines = [];
  for (const c of CASES) {
    const im = R.get(c.id).impacts, all = new Set(im.flatMap((i) => i.paras)), dir = new Set(im.filter((i) => i.level === "direct").flatMap((i) => i.paras));
    const good = new Set([...c.direct.flat(), ...c.indirect.flat(), ...c.ok]), chg = new Set(c.change);
    const miss = c.direct.filter((g) => !g.some((p) => all.has(p)));
    need += c.direct.length; found += c.direct.length - miss.length; asDirect += c.direct.filter((g) => g.some((p) => dir.has(p))).length;
    ind += c.indirect.length; indF += c.indirect.filter((g) => g.some((p) => all.has(p))).length;
    const scored = im.filter((i) => !i.paras.every((p) => chg.has(p))), fp = scored.filter((i) => !i.paras.some((p) => good.has(p)));
    rep += scored.length; wrong += fp.length; dRep += scored.filter((i) => i.level === "direct").length; dWrong += fp.filter((i) => i.level === "direct").length;
    if (detail) { lines.push(`  ${c.id} 找到 ${c.direct.length - miss.length}/${c.direct.length}` + (miss.length ? ` 漏 ${miss.map((g) => g[0]).join(" ")}` : ""));
      for (const i of fp) lines.push(`     ? ${i.level} ${i.paras.slice(0, 5)} ${i.why} «${(paraText.get(i.paras[0]) ?? "").slice(0, 40)}»`); }
  }
  console.log(`${arm}#${run} 直接影响找到 ${pct(found, need)} 其中定为直接 ${pct(asDirect, need)} | 间接 ${pct(indF, ind)} | 答案外 ${pct(wrong, rep)} 其中直接级 ${pct(dWrong, dRep)}`);
  if (lines.length) console.log(lines.join("\n"));
}
