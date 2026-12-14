/**
 * 提示词预览：不连 DB、不调 LLM，用假上下文把 builder 渲染出来打到终端，
 * 方便改完 prompt 后肉眼核对最终发给模型的文本。
 *
 *   pnpm --filter @ai-novel/worker exec ts-node --transpile-only scripts/preview-prompt.ts [taskType]
 *
 * 不传 taskType 则列出所有可用 type。
 */
import { PROMPT_BUILDERS } from "../src/prompts/onboarding-builders";
import { CHAPTER_BUILDERS } from "../src/prompts/chapter-builders";
import { CONTINUE_BUILDERS, continueVariantsBuilder } from "../src/prompts/continue-builders";
import { REWRITE_BUILDERS } from "../src/prompts/rewrite-builders";
import { POLISH_BUILDERS } from "../src/prompts/polish-builders";
import { INSPIRE_BUILDERS } from "../src/prompts/inspire-builders";
import {
  ChapterCheckSchema,
  ConsistencyIssuesSchema,
  CoreCheckSchema,
  PacingCheckSchema,
  chapterCheckBuilder,
  consistencyCharacterBuilder,
  consistencyWorldRuleBuilder,
  coreCheckBuilder,
  pacingCheckBuilder,
} from "../src/prompts/analyze-builders";
import { SCHEMAS } from "../src/prompts/schemas";
import { CHAPTER_SCHEMAS } from "../src/prompts/chapter-builders";
import { ContinueVariantsSchema } from "../src/prompts/continue-builders";
import type { ZodTypeAny } from "zod";

const core = {
  desire: "找回自己的真名",
  obstacle: "三大剧门的追杀",
  flaw: "不敢承认自己动过杀心",
  conflict: "要真名就得认下屠村的旧账",
  cost: "记起来的那一刻，他会失去现在的自己",
};

const onboardingCtx = {
  onboardingId: "ob_x",
  oneLiner: "失忆剑客靠着一张写满陌生人名字的破布，一路追查自己到底是谁",
  genre: "古风武侠",
  tags: ["失忆", "复仇", "群像"],
  style: "克制、画面感强、动作驱动",
  core,
  generatedRules: [
    { title: "镌名秘术", category: "power", summary: "以心头血镌他人之名，可借其血脉", desc: "…" },
    { title: "三大剧门", category: "geo", summary: "以戏班为掩护的三家暗杀门派", desc: "…" },
    { title: "守名禁律", category: "rule", summary: "持他人真名者每年须祭名一次", desc: "…" },
  ] as never,
  generatedChars: [
    { name: "宁殊", roleType: "hero", intro: "失忆少年剑客", motivation: "找回真名", appearance: "左眉旧疤", tags: [] },
    { name: "燕未央", roleType: "villain", intro: "金台少主", motivation: "夺回真名", appearance: "金质鬼面", tags: [] },
    { name: "苏桃", roleType: "ally", intro: "女说书人", motivation: "搜集失踪者档案", appearance: "杏色斗篷", tags: [] },
  ] as never,
  generatedOutline: { act1: "宁殊在荒寺醒来…", act2: "追查深入…", act3: "断崖决战…" },
};

const chapterCtx = {
  workTitle: "镌名孤剑",
  workCore: core,
  chapter: {
    number: 12,
    title: "铜铃响时",
    goal: "逼燕未央交出母亲的玉佩",
    plainText: "宁殊推开执法堂的侧门。烛火晃了一下。\n\n燕未央没有回头。",
  },
  prevChapter: { number: 11, title: "夜访", summary: "宁殊查到玉佩在金台执法堂。" },
  knownCharacters: ["宁殊", "燕未央"],
  knownWorldRules: ["镌名秘术"],
  knownForeshadows: ["母亲的玉佩"],
};

const relations = [
  { id: "rel1", fromName: "宁殊", toName: "燕未央", type: "宿敌", visible: true, note: "三年来互相追杀" },
  { id: "rel2", fromName: "燕未央", toName: "宁殊", type: "同门师兄弟", visible: false, note: "屠村前同拜一师，宁殊已失忆" },
];

const volume = {
  id: "v2",
  title: "卷二 · 镌名孤证",
  description:
    "宁殊查明自己曾是镌名血脉最后传人，每接近真相一次旧伤便发作。他必须在折寿动用血脉与眼睁睁看同伴受伤之间反复取舍，最终误信燕未央设下的局，亲手伤了苏桃。",
  order: 2,
  chapterIndex: 4,
  chapterCount: 10,
  targetChapters: 10,
};

const writeCtx = {
  chapter: { id: "c1", number: 12, title: "铜铃响时", goal: "逼燕未央交出玉佩", wordCount: 1200, cursorPrefix: "宁殊推开执法堂的侧门。烛火晃了一下。\n\n燕未央没有回头。" },
  volume,
  relations,
  prevChapterDigest: {
    number: 11,
    title: "夜访",
    digest:
      "本章场景在金台外围的旧戏台，夜雨未停。宁殊从苏桃口中问出母亲玉佩被燕未央贴身收着，决定当夜潜入执法堂。他在戏台后独自试了一次镌名，旧伤发作到握不住剑，被苏桃撞见后两人第一次争执。章末宁殊独自离开，雨里传来铜铃声。",
  },
  recentScenes: [
    {
      number: 10,
      title: "旧账",
      scenes: ["清河镇药铺，苏桃替宁殊换药", "镇口石桥，两人被金台探子盯上"],
      isCurrent: false,
    },
    {
      number: 11,
      title: "夜访",
      scenes: ["金台外围旧戏台，苏桃说出玉佩下落", "戏台后巷，宁殊试镌名旧伤发作"],
      isCurrent: false,
    },
    {
      number: 12,
      title: "铜铃响时",
      scenes: ["执法堂侧门，宁殊潜入"],
      isCurrent: true,
    },
  ],
  chapterBeats: [{ type: "plant", desc: "案上铜铃铃舌被人取走" }],
  core,
  workMeta: { genre: "古风武侠", style: "克制、画面感强", tags: ["失忆"] },
  prevSummaries: [
    { chapterId: "c0", number: 11, title: "夜访", summary: "宁殊查到玉佩在金台执法堂。", stale: true },
  ],
  characters: [
    { id: "a", name: "宁殊", roleType: "hero", intro: "失忆少年剑客", desire: "找回真名", flaw: "不敢承认动过杀心" },
    { id: "b", name: "燕未央", roleType: "villain", intro: "金台少主", desire: "夺回真名", flaw: "对宁殊下不了死手" },
  ],
  charactersFallback: false,
  worldRules: [
    {
      id: "r",
      title: "镌名秘术",
      category: "power",
      summary: "以心头血镌他人之名，可借其血脉",
      forbidden: false,
      rules: ["每镌一名折寿三年", "被镌之人身死则印记同散"],
    },
    {
      id: "r2",
      title: "守名禁律",
      category: "rule",
      summary: "持他人真名者每年立春须祭名一次，否则被名字反噬",
      forbidden: true,
      rules: ["失约者逐渐忘记自己的姓氏与面容"],
    },
  ],
  worldRulesFallback: false,
  openForeshadows: [
    {
      id: "f",
      title: "母亲的玉佩",
      plantedAt: "c0",
      importance: 3,
      description: "玉佩背面刻着半个宁字，是宁殊真名的唯一物证，现在燕未央手里",
    },
  ],
  materials: [{ id: "m", kind: "scene", title: "夜雨客栈", content: "檐水成线，堂内只剩两盏灯。" }],
} as never;

const rewriteCtx = {
  workTitle: "镌名孤剑",
  chapter: { id: "c1", number: 12, title: "铜铃响时", goal: "逼燕未央交出玉佩", pacingLabel: "冲突", style: "克制" },
  workCore: core,
  workMeta: { genre: "古风武侠", style: "克制、画面感强", tags: ["失忆"] },
  selection: {
    text: "宁殊看着他，说了一句话。",
    before: "烛火晃了一下。",
    after: "燕未央笑了。",
    fallbackToParagraph: true,
    fallbackToFullChapter: false,
  },
  characters: [
    { name: "宁殊", roleType: "hero", intro: "失忆少年剑客", desire: "找回真名", flaw: "不敢承认动过杀心", aliases: ["无痕"] },
    { name: "燕未央", roleType: "villain", intro: "金台少主", desire: "夺回被镌走的真名", flaw: "对宁殊下不了死手", aliases: [] },
  ],
  worldRules: [
    { title: "镌名秘术", summary: "以心头血镌他人之名", forbidden: false, rules: ["每镌一名折寿三年"] },
    { title: "守名禁律", summary: "持他人真名者每年须祭名一次", forbidden: true, rules: [] },
  ],
  openForeshadows: [
    { title: "母亲的玉佩", importance: 3, description: "背面刻着半个宁字，是宁殊真名的唯一物证" },
  ],
  relations: relations.map(({ fromName, toName, type, visible, note }) => ({
    fromName,
    toName,
    type,
    visible,
    note,
  })),
  volume: {
    title: volume.title,
    description: volume.description,
    chapterIndex: volume.chapterIndex,
    chapterCount: volume.chapterCount,
  },
};

const inspireCtx = {
  workTitle: "镌名孤剑",
  workMeta: { genre: "古风武侠", style: "克制、画面感强", tags: ["失忆", "复仇"] },
  workCore: core,
  chapter: { number: 12, title: "铜铃响时", goal: "逼燕未央交出玉佩", pacingLabel: "冲突", tailExcerpt: "燕未央没有回头。" },
  characters: [
    { name: "宁殊", roleType: "hero", desire: "找回真名" },
    { name: "燕未央", roleType: "villain", desire: "夺回被镌走的真名" },
  ],
  worldRules: [
    { title: "镌名秘术", category: "power", summary: "以心头血镌他人之名，可借其血脉，每镌一名折寿三年" },
    { title: "三大剧门", category: "geo", summary: "以戏班为掩护的三家暗杀门派：金台、玉台、离台" },
  ],
  openForeshadows: [
    { title: "母亲的玉佩", importance: 3 },
    { title: "檐角铜铃", importance: 2 },
  ],
  relations: relations.map(({ fromName, toName, type, visible }) => ({
    fromName,
    toName,
    type,
    visible,
  })),
  progress: { current: 12, total: 24 },
};

type Entry = () => { system: string; user: string; temperature?: number; maxTokens?: number };

const registry: Record<string, Entry> = {};
for (const [k, b] of Object.entries(PROMPT_BUILDERS)) registry[k] = () => b.build(onboardingCtx as never);
for (const [k, b] of Object.entries(CHAPTER_BUILDERS)) registry[k] = () => b.build(chapterCtx as never);
for (const [k, b] of Object.entries(CONTINUE_BUILDERS))
  registry[k] = () => b.build({ context: writeCtx, length: "normal", hint: null });
registry.continue_variants = () => continueVariantsBuilder.build({ context: writeCtx, length: "normal", hint: null });
for (const [k, b] of Object.entries(REWRITE_BUILDERS))
  registry[k] = () => b.build({ context: rewriteCtx as never, hint: k === "bubble_rewrite" ? "改成第一人称" : null });
for (const [k, b] of Object.entries(POLISH_BUILDERS))
  registry[k] = () => b.build({ context: rewriteCtx as never, hint: null });
for (const [k, b] of Object.entries(INSPIRE_BUILDERS))
  registry[k] = () => b.build({ context: inspireCtx as never, hint: null }).prompt;
registry.chapter_check = () =>
  chapterCheckBuilder.build({
    workTitle: "镌名孤剑",
    workCore: core,
    chapter: { number: 12, title: "铜铃响时", goal: "逼燕未央交出玉佩", digest: "本章场景在金台执法堂…", plainText: "" },
    characters: [{ name: "宁殊", roleType: "hero", flaw: "不敢承认动过杀心" }],
    worldRules: [{ title: "镌名秘术", summary: "以心头血镌他人之名" }],
  });
registry.consistency_character = () =>
  consistencyCharacterBuilder.build({
    workTitle: "镌名孤剑",
    character: { name: "宁殊", roleType: "hero", desire: "找回真名", flaw: "不敢承认动过杀心", arc: "从逃避到承担" },
    appearances: [{ chapterId: "c3", number: 3, title: "荒寺", digest: "宁殊醒来。" }],
    latestChapterNumber: 12,
  });
registry.consistency_world_rule = () =>
  consistencyWorldRuleBuilder.build({
    workTitle: "镌名孤剑",
    rule: { title: "镌名秘术", category: "power", summary: "以心头血镌他人之名", desc: "每镌一名折寿三年。" },
    involvedChapters: [{ chapterId: "c5", number: 5, title: "第一刀", digest: "宁殊镌下第一个名字。" }],
  });
registry.pacing_check = () =>
  pacingCheckBuilder.build({
    workTitle: "镌名孤剑",
    chapters: [{ number: 1, title: "荒寺", digest: "宁殊醒来。", conflictScore: 3, excitementCount: 0 }],
  });
registry.core_check = () =>
  coreCheckBuilder.build({
    workTitle: "镌名孤剑",
    workCore: core,
    chapters: [{ chapterId: "c1", number: 1, title: "荒寺", digest: "宁殊醒来。" }],
    heroName: "宁殊",
  });

/** JSON 类任务的 zod schema，用来核对模型输出是否真能通过生产校验。 */
const schemas: Record<string, ZodTypeAny> = {
  ...Object.fromEntries(Object.entries(SCHEMAS).map(([k, v]) => [k, v.zod])),
  ...Object.fromEntries(Object.entries(CHAPTER_SCHEMAS).map(([k, v]) => [k, v.zod])),
  continue_variants: ContinueVariantsSchema,
  chapter_check: ChapterCheckSchema,
  consistency_character: ConsistencyIssuesSchema,
  consistency_world_rule: ConsistencyIssuesSchema,
  pacing_check: PacingCheckSchema,
  core_check: CoreCheckSchema,
};
for (const [k, b] of Object.entries(INSPIRE_BUILDERS)) {
  schemas[k] = b.build({ context: inspireCtx as never, hint: null }).schema;
}

const want = process.argv[2];
const doRun = process.argv.includes("--run");
if (!want) {
  console.log("可用 taskType：\n  " + Object.keys(registry).sort().join("\n  "));
  console.log("\n加 --run 会用 .env 里的真实 LLM 跑一次，打印模型输出。");
  process.exit(0);
}
const entry = registry[want];
if (!entry) {
  console.error(`未知 taskType: ${want}`);
  process.exit(1);
}
const p = entry();
console.log(`===== ${want} =====`);
console.log(`temperature=${p.temperature} maxTokens=${p.maxTokens}`);
console.log(`\n----- SYSTEM (${p.system.length} 字) -----\n${p.system}`);
console.log(`\n----- USER (${p.user.length} 字) -----\n${p.user}`);
console.log(`\n----- 合计 ${p.system.length + p.user.length} 字 -----`);

if (doRun) {
  void (async () => {
    // 懒加载：不加 --run 时不需要 env / 网络
    const dotenv = await import("dotenv");
    dotenv.config({ path: `${__dirname}/../.env` });
    const OpenAI = (await import("openai")).default;
    const client = new OpenAI({
      baseURL: process.env.LLM_BASE_URL,
      apiKey: process.env.LLM_API_KEY,
    });
    const built = entry() as ReturnType<Entry> & {
      responseFormatKind?: string;
      jsonSchemaName?: string;
      jsonSchema?: object;
    };
    const t0 = Date.now();
    const res = await client.chat.completions.create({
      model: process.env.LLM_DEFAULT_MODEL || "deepseek-chat",
      messages: [
        { role: "system", content: built.system },
        { role: "user", content: built.user },
      ],
      temperature: built.temperature,
      max_tokens: built.maxTokens,
      ...(built.responseFormatKind === "json_schema"
        ? { response_format: { type: "json_object" as const } }
        : {}),
    });
    const out = res.choices[0]?.message?.content ?? "(空)";
    // 与 seed / wordCount 同口径：只数汉字，不含标点与空行
    const cjk = (out.match(/[\u4E00-\u9FFF]/g) || []).length;
    const u = res.usage;
    const cap = built.maxTokens ?? 0;
    const used = u?.completion_tokens ?? 0;
    console.log(
      `\n===== 模型输出（${Date.now() - t0}ms，汉字 ${cjk} / 字符 ${out.length}）` +
        ` tokens: prompt ${u?.prompt_tokens} / completion ${used} of ${cap}` +
        `${cap && used > cap * 0.9 ? "  ⚠ 逼近 maxTokens，有被截断风险" : ""}` +
        ` finish=${res.choices[0]?.finish_reason} =====`,
    );
    const schema = schemas[want];
    if (schema) {
      try {
        const parsed = JSON.parse(out.trim().replace(/^```(json)?\s*|\s*```$/g, ""));
        const r = schema.safeParse(parsed);
        console.log(
          r.success
            ? "zod: PASS"
            : "zod: FAIL -> " + JSON.stringify(r.error.issues.slice(0, 6)),
        );
      } catch (e) {
        console.log("JSON parse FAIL: " + (e as Error).message);
      }
    }
    console.log(out);
  })();
}
