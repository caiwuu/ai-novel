/**
 * §17.4.1 章节摘要 / digest builder。
 *
 * 与 onboarding builder 一样，每种 type 维护一份 zod schema + JSON Schema。
 * 区别：summary 是给 prompt 上下文用的（短）；digest 给 M4 体检用（结构化）。
 */
import { z } from "zod";
import type { PromptBuildResult, PromptBuilder } from "./types";

// ===== Context shape（不与 OnboardingContext 共用）==========================

export interface ChapterPromptContext {
  workTitle: string;
  workCore: {
    desire: string | null;
    obstacle: string | null;
    flaw: string | null;
    conflict: string | null;
    cost: string | null;
  };
  chapter: {
    number: number;
    title: string;
    goal: string | null;
    plainText: string; // 已被调用方截到 5k 字符以内
  };
  prevChapter?: {
    number: number;
    title: string;
    summary: string | null;
  };
  // 仅 digest 用：让 LLM 知道哪些角色 / 规则 / 伏笔正在被本章 join
  knownCharacters?: string[]; // 角色名
  knownWorldRules?: string[]; // 规则 title
  knownForeshadows?: string[]; // 伏笔 title
}

// ===== chapter_summary =====================================================

export const ChapterSummarySchema = z.object({
  // min 放宽到 10：正文很短时允许摘要同样短，避免逼 LLM 硬凑字数产生幻觉
  summary: z.string().min(10).max(120),
});
export type ChapterSummaryParsed = z.infer<typeof ChapterSummarySchema>;

const summaryJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["summary"],
  properties: {
    summary: { type: "string", minLength: 10, maxLength: 120 },
  },
};

export const chapterSummaryBuilder: PromptBuilder<ChapterPromptContext> = {
  build(ctx): PromptBuildResult {
    const five = formatCore(ctx.workCore);
    const prev = ctx.prevChapter?.summary
      ? `上一章（第${ctx.prevChapter.number}章 · ${ctx.prevChapter.title}）梗概：${ctx.prevChapter.summary}`
      : "（无上一章）";

    const system = `你是网文章节摘要师。给定一章正文，产出一句章节梗概（信息充足时 60-100 字）。

这份摘要会被喂给后续的续写与体检任务当作"前情"，所以准确远比好看重要。

要求：
1. 【最高优先级】只压缩正文中实际存在的信息，严禁编造正文里没有的情节、人物、地点或结果。
   正文没交代的事一律不写，宁可摘要不完整，也不要补一个"合理的"结果。
2. 【专有名词】人物、地点、物件一律用正文里的原名（"宁殊"而不是"主角"，"金台"而不是"某势力"）。
   下游任务靠这些名字对齐上下文，用代称等于丢信息。
3. 摘要长度必须与正文信息量成比例：正文只有一两句话时，摘要就概括这一两句（可短至 10-20 字），绝不为凑字数扩写。
4. 信息充足时：写清"谁、做了什么、被什么挡住、结果如何"，并带出章末停在哪里。
5. 不要使用"本章讲述了…""在这一章中"这种总结口吻；用叙述口吻直接陈述发生的事。
6. 不要评价（"精彩地""巧妙地"），不要预告后续（"为下一章埋下伏笔"）。
7. 已经发生的关键转折要点出来，不要为了避免剧透而含糊其辞——这是给作者和程序看的，不是给读者的宣传语。`;

    const user = `《${ctx.workTitle}》故事五字段：
${five}

${prev}

本章信息：
- 第${ctx.chapter.number}章 · ${ctx.chapter.title}
- 章目标：${ctx.chapter.goal || "（未设）"}

本章正文（已截）：
${ctx.chapter.plainText}

仅返回 JSON：{ "summary": "..." }`;

    return {
      system,
      user,
      temperature: 0.5,
      maxTokens: 300,
      responseFormatKind: "json_schema",
      jsonSchemaName: "ChapterSummary",
      jsonSchema: summaryJsonSchema,
    };
  },
};

// ===== chapter_digest =======================================================

export const ChapterDigestSchema = z.object({
  digest: z.string().min(150).max(600),
  scenes: z.array(z.string().min(5).max(50)).min(1).max(8),
  beats: z
    .array(
      z.object({
        type: z.enum(["plant", "resolve", "climax", "turn"]),
        desc: z.string().min(5).max(80),
      }),
    )
    .max(10),
});
export type ChapterDigestParsed = z.infer<typeof ChapterDigestSchema>;

const digestJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["digest", "scenes", "beats"],
  properties: {
    digest: { type: "string", minLength: 150, maxLength: 600 },
    scenes: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      items: { type: "string", minLength: 5, maxLength: 50 },
    },
    beats: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "desc"],
        properties: {
          type: { type: "string", enum: ["plant", "resolve", "climax", "turn"] },
          desc: { type: "string", minLength: 5, maxLength: 80 },
        },
      },
    },
  },
};

export const chapterDigestBuilder: PromptBuilder<ChapterPromptContext> = {
  build(ctx): PromptBuildResult {
    const five = formatCore(ctx.workCore);
    const chars = ctx.knownCharacters?.length
      ? ctx.knownCharacters.join("、")
      : "（无）";
    const rules = ctx.knownWorldRules?.length
      ? ctx.knownWorldRules.join("、")
      : "（无）";
    const fores = ctx.knownForeshadows?.length
      ? ctx.knownForeshadows.join("、")
      : "（无）";

    const system = `你是网文章节结构分析师。给定一章正文，产出 3 项结构化数据，供后续体检 / 一致性引擎使用。

这是机器要消费的结构化数据，不是给人看的宣传文案：准确、可核对、不加修饰。

1. digest：250-500 字的结构化叙述，按 "场景设置 → 人物动作 → 冲突激化 → 情绪转折 → 章末钩子" 五段说清楚本章脉络（段间用句号衔接，不要分行不要小标题）。
2. scenes：场景列表（1-8 项），每项一句话点出"在哪 / 谁在 / 干什么"。按正文出现顺序排列。
3. beats：本章的关键节拍（最多 10 个）。type 取值：
   - plant：埋下伏笔
   - resolve：回收旧伏笔
   - climax：本章高潮
   - turn：人物决断 / 关系翻转
   只在确认发生时才标，不要凑数；本章一个都没有就给空数组。

硬性要求：
- 【只写正文有的】严禁推断、补全或美化。正文没写结果的冲突，就写"未给出结果"。
- 【用原名】人物、地点、物件、势力一律用正文原名，不要用"主角""某人""那个组织"。
- digest 要还原"谁主动选择了什么、为什么这么选"，而不只是"发生了什么"。
- 上方列出的"已知出场角色 / 规则 / 伏笔"只是提示，正文里没出现的不要写进来。`;

    const user = `《${ctx.workTitle}》故事五字段：
${five}

本章信息：
- 第${ctx.chapter.number}章 · ${ctx.chapter.title}
- 章目标：${ctx.chapter.goal || "（未设）"}
- 已知出场角色：${chars}
- 已知涉及规则：${rules}
- 已知关联伏笔：${fores}

本章正文（已截）：
${ctx.chapter.plainText}

仅返回 JSON：{ "digest": "...", "scenes": ["..."], "beats": [{ "type": "plant"|"resolve"|"climax"|"turn", "desc": "..." }] }`;

    return {
      system,
      user,
      temperature: 0.4,
      maxTokens: 1500,
      responseFormatKind: "json_schema",
      jsonSchemaName: "ChapterDigest",
      jsonSchema: digestJsonSchema,
    };
  },
};

// ===== extract_hooks（A.1.3 提取本章伏笔候选）==============================

export const ExtractHooksSchema = z.object({
  hooks: z
    .array(
      z.object({
        title: z.string().min(2).max(30),
        description: z.string().min(8).max(160),
        importance: z.number().int().min(1).max(3),
      }),
    )
    .min(1)
    .max(6),
});
export type ExtractHooksParsed = z.infer<typeof ExtractHooksSchema>;

const extractHooksJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["hooks"],
  properties: {
    hooks: {
      type: "array",
      minItems: 1,
      maxItems: 6,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "description", "importance"],
        properties: {
          title: { type: "string", minLength: 2, maxLength: 30 },
          description: { type: "string", minLength: 8, maxLength: 160 },
          importance: { type: "integer", minimum: 1, maximum: 3 },
        },
      },
    },
  },
};

export const extractHooksBuilder: PromptBuilder<ChapterPromptContext> = {
  build(ctx): PromptBuildResult {
    const known = (ctx.knownForeshadows ?? []).join(" / ") || "（无）";
    const system = `你是网文伏笔猎手。通读本章正文，找出 2-5 个"已经埋下但尚未揭示"的伏笔候选：
- 反常细节（多余的道具、刻意的动作、说了一半的话）
- 未解释的因果（为什么他知道 / 为什么她躲开）
- 与已有设定冲突或留白之处

要求：
1. 【必须来自正文】每条都要能在正文里指出对应的原句或细节。不要提"建议作者埋一个…"，
   那是创作建议不是伏笔提取；正文里找不到就少给几条，宁可只给 2 条。
2. title 2-12 字，名词性短语（如"母亲的旧纸条"），用正文里的原词。
3. description 一句话讲清两件事：正文里埋的是什么细节 + 将来可以怎么引爆。
4. importance：3=能牵动主线 2=支线或人物关系 1=氛围与质感。
   不要全给 3；一章里通常最多一条到得了主线级。
5. 避开已有伏笔（下方列出），措辞不同但指同一件事的也算重复。
6. 已经在本章内被解释清楚的细节不算伏笔。
仅返回 JSON。`;
    const user = `《${ctx.workTitle}》第${ctx.chapter.number}章 · ${ctx.chapter.title}
已有伏笔（避免重复）：${known}

本章正文（已截）：
${ctx.chapter.plainText}

仅返回 JSON：{ "hooks": [{ "title": "...", "description": "...", "importance": 1|2|3 }] }`;
    return {
      system,
      user,
      temperature: 0.6,
      maxTokens: 900,
      responseFormatKind: "json_schema",
      jsonSchemaName: "ExtractHooks",
      jsonSchema: extractHooksJsonSchema,
    };
  },
};

// ===== suggest_scenes（AI 建议在哪里分场）====================================

export const SuggestScenesSchema = z.object({
  scenes: z
    .array(
      z.object({
        title: z.string().min(2).max(20),
        location: z.string().max(30).nullable().optional(),
        storyTime: z.string().max(30).nullable().optional(),
        goal: z.string().max(80).nullable().optional(),
        /**
         * 该场第一段的开头原文。前端靠它在文档里定位插入点，
         * 所以必须是正文里逐字存在的一串，不能改写、不能加引号。
         */
        anchorText: z.string().min(6).max(40),
      }),
    )
    .min(1)
    .max(8),
});
export type SuggestScenesParsed = z.infer<typeof SuggestScenesSchema>;

const suggestScenesJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["scenes"],
  properties: {
    scenes: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "anchorText"],
        properties: {
          title: { type: "string", minLength: 2, maxLength: 20 },
          location: { type: "string", maxLength: 30 },
          storyTime: { type: "string", maxLength: 30 },
          goal: { type: "string", maxLength: 80 },
          anchorText: { type: "string", minLength: 6, maxLength: 40 },
        },
      },
    },
  },
};

export const suggestScenesBuilder: PromptBuilder<ChapterPromptContext> = {
  build(ctx): PromptBuildResult {
    const system = `你是小说结构编辑。给定一章正文，判断它由几场戏组成，并指出每一场从哪里开始。

【什么叫换场】地点、时间、视角人物，三者任一发生切换就是换了一场。
一章通常 2-4 场。真的从头到尾就一场（同一地点、连续时间、同一视角）时，也要如实只给一场——
不要为了凑数硬切。

【anchorText 是关键】它是这一场**第一个段落的开头原文**，前端要拿它在正文里做精确匹配来定位。
所以：
- 必须逐字照抄正文，连标点都不能改
- 取 8-20 个字，长到足以在全章里唯一定位
- 不要加引号、不要用省略号、不要写"第X段"这种描述
- 第一场的 anchorText 就是全章的开头

其余字段尽量填：
- title 2-12 字，点出这一场在演什么（"破庙夜谈"），不要写"第一场"
- location 这一场发生在哪
- storyTime 故事内时间（"当夜"/"次日清晨"/"三年后"）
- goal 这一场要达成什么（一句话）
拿不准就留空，不要编。

仅返回 JSON。`;

    const user = `《${ctx.workTitle}》第${ctx.chapter.number}章 · ${ctx.chapter.title}

【重要】只对下方「本章正文」中**已经写出来**的内容分场，不要编造正文里没有出现的后续情节；每一场的 anchorText 必须逐字取自下方正文。

本章正文：
${ctx.chapter.plainText}

仅返回 JSON：{ "scenes": [{ "title", "location", "storyTime", "goal", "anchorText" }] }`;

    return {
      system,
      user,
      temperature: 0.3,
      maxTokens: 1500,
      responseFormatKind: "json_schema",
      jsonSchemaName: "SuggestScenes",
      jsonSchema: suggestScenesJsonSchema,
    };
  },
};

// ===== helpers ==============================================================

function formatCore(c: ChapterPromptContext["workCore"]): string {
  return [
    `- 主角欲望：${c.desire || "（未提供）"}`,
    `- 外部阻碍：${c.obstacle || "（未提供）"}`,
    `- 内心缺陷：${c.flaw || "（未提供）"}`,
    `- 核心冲突：${c.conflict || "（未提供）"}`,
    `- 失败代价：${c.cost || "（未提供）"}`,
  ].join("\n");
}

// ----- registry -----
export const CHAPTER_BUILDERS = {
  chapter_summary: chapterSummaryBuilder,
  chapter_digest: chapterDigestBuilder,
  extract_hooks: extractHooksBuilder,
  suggest_scenes: suggestScenesBuilder,
} as const;

export const CHAPTER_SCHEMAS = {
  chapter_summary: {
    zod: ChapterSummarySchema,
    name: "ChapterSummary",
  },
  chapter_digest: {
    zod: ChapterDigestSchema,
    name: "ChapterDigest",
  },
  extract_hooks: {
    zod: ExtractHooksSchema,
    name: "ExtractHooks",
  },
  suggest_scenes: {
    zod: SuggestScenesSchema,
    name: "SuggestScenes",
  },
} as const;

export type ChapterTaskType = keyof typeof CHAPTER_BUILDERS;
