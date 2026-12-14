/**
 * Tools 提示词预览 / 实跑（对应 worker 的 scripts/preview-prompt.ts）。
 *
 *   pnpm --filter @ai-novel/api exec ts-node --transpile-only scripts/preview-tool-prompt.ts [kind] [--run]
 *
 * kind: inspire_seeds | outline_gen | world_batch | character_batch
 */
import {
  buildCharacterBatch,
  buildInspireSeeds,
  buildOutlineGen,
  buildWorldBatch,
  type BuiltPrompt,
} from "../src/modules/tools/prompts";
import { normalizeToolOutput } from "../src/modules/tools/tools.service";
import type { ToolKind } from "@ai-novel/shared";

const outlineCtx = {
  workTitle: "镌名孤剑",
  workGenre: "古风武侠",
  workStyle: "克制、画面感强、动作驱动",
  coreDesire: "找回自己的真名",
  coreObstacle: "三大剧门的追杀",
  coreFlaw: "不敢承认自己动过杀心",
  coreConflict: "要真名就得认下屠村的旧账",
  coreCost: "记起来的那一刻，他会失去现在的自己",
  existingChapters: [
    { number: 1, title: "荒寺无名" },
    { number: 2, title: "第一个名字" },
  ],
};

const registry: Record<string, () => BuiltPrompt> = {
  inspire_seeds: () =>
    buildInspireSeeds({ genre: "古风武侠", tone: "冷硬", keywords: ["失忆", "真名"], count: 5 }),
  outline_gen: () =>
    buildOutlineGen({ workId: "w1", volumeCount: 1, chaptersPerVolume: 10, hint: null } as never, outlineCtx),
  world_batch: () =>
    buildWorldBatch({ genre: "古风武侠", theme: "名字即命运", count: 8 } as never),
  character_batch: () =>
    buildCharacterBatch({
      genre: "古风武侠",
      hint: "群像，反派要有说服力",
      composition: [
        { roleType: "hero", count: 1 },
        { roleType: "villain", count: 2 },
        { roleType: "ally", count: 3 },
      ],
    } as never),
};

const want = process.argv[2];
const doRun = process.argv.includes("--run");
if (!want || !registry[want]) {
  console.log("可用 kind：" + Object.keys(registry).join(" | ") + "   （加 --run 实跑）");
  process.exit(want ? 1 : 0);
}

const p = registry[want]();
console.log(`===== ${want} =====`);
console.log(`temperature=${p.temperature} maxTokens=${p.maxTokens}`);
console.log(`\n----- SYSTEM (${p.system.length} 字) -----\n${p.system}`);
console.log(`\n----- USER (${p.user.length} 字) -----\n${p.user}`);

if (doRun) {
  void (async () => {
    const dotenv = await import("dotenv");
    dotenv.config({ path: `${__dirname}/../.env` });
    const OpenAI = (await import("openai")).default;
    const client = new OpenAI({
      baseURL: process.env.LLM_BASE_URL,
      apiKey: process.env.LLM_API_KEY,
    });
    const t0 = Date.now();
    const res = await client.chat.completions.create({
      model: process.env.LLM_DEFAULT_MODEL || "deepseek-chat",
      messages: [
        { role: "system", content: p.system },
        { role: "user", content: p.user },
      ],
      temperature: p.temperature,
      max_tokens: p.maxTokens,
      response_format: { type: "json_object" },
    });
    const out = res.choices[0]?.message?.content ?? "(空)";
    const used = res.usage?.completion_tokens ?? 0;
    console.log(
      `\n===== 模型输出（${Date.now() - t0}ms，字符 ${out.length}）` +
        ` tokens: ${used} of ${p.maxTokens}` +
        `${used > p.maxTokens * 0.9 ? "  ⚠ 逼近上限" : ""} finish=${res.choices[0]?.finish_reason} =====`,
    );
    // 用真实 zod schema 校验，确认 prompt 改动没有把输出撑出 schema 之外
    try {
      const parsed = JSON.parse(out.trim().replace(/^```(json)?\s*|\s*```$/g, ""));
      // 与生产链路一致：先归一再校验
      const r = p.zod.safeParse(normalizeToolOutput(want as ToolKind, parsed));
      console.log(
        r.success
          ? "zod: PASS"
          : "zod: FAIL -> " + JSON.stringify(r.error.issues.slice(0, 6)),
      );
    } catch (e) {
      console.log("JSON parse FAIL: " + (e as Error).message);
    }
    console.log(out.slice(0, 1500));
  })();
}
