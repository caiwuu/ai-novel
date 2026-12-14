/**
 * §16.6 Onboarding 5 个 generate type 的 zod schema + JSON schema。
 *
 * 同一文件维护两份：
 * - `*Schema` (zod)：worker 二次校验 LLM 输出
 * - `*JsonSchema` (JSON Schema 对象)：传给 OpenAI `response_format: json_schema`
 *
 * 两份必须保持同步，所有字段长度上下限来自 §16.6 模板。
 */
import { z } from "zod";

// ----- WorldCategory / CharacterRoleType 与 packages/shared/api-types.ts 一致 -----
const WORLD_CATEGORIES = ["power", "race", "geo", "rule", "history"] as const;
const CHARACTER_ROLES = [
  "hero",
  "heroine",
  "villain",
  "ally",
  "mystery",
  "other",
] as const;

// ===== onboard_titles ========================================================
export const TitlesSchema = z.object({
  titles: z
    .array(z.string().min(2).max(24))
    .min(5)
    .max(5),
});
export type TitlesOutput = z.infer<typeof TitlesSchema>;

export const titlesJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["titles"],
  properties: {
    titles: {
      type: "array",
      minItems: 5,
      maxItems: 5,
      items: { type: "string", minLength: 2, maxLength: 24 },
    },
  },
};

// ===== onboard_world_seed ====================================================
export const WorldSeedSchema = z.object({
  rules: z
    .array(
      z.object({
        title: z.string().min(2).max(30),
        category: z.enum(WORLD_CATEGORIES),
        summary: z.string().min(10).max(80),
        desc: z.string().min(30).max(300),
      }),
    )
    .min(3)
    .max(3),
});
export type WorldSeedOutput = z.infer<typeof WorldSeedSchema>;

export const worldSeedJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["rules"],
  properties: {
    rules: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "category", "summary", "desc"],
        properties: {
          title: { type: "string", minLength: 2, maxLength: 30 },
          category: { type: "string", enum: [...WORLD_CATEGORIES] },
          summary: { type: "string", minLength: 10, maxLength: 80 },
          desc: { type: "string", minLength: 30, maxLength: 300 },
        },
      },
    },
  },
};

// ===== onboard_character_seed ================================================
export const CharacterSeedSchema = z.object({
  characters: z
    .array(
      z.object({
        name: z.string().min(1).max(20),
        roleType: z.enum(CHARACTER_ROLES),
        intro: z.string().min(20).max(120),
        motivation: z.string().min(10).max(80),
        // 内心缺陷：一致性体检、OOC 判断都靠它；之前不生成，新书角色卡这一栏全是空的
        flaw: z.string().min(6).max(60),
        appearance: z.string().min(10).max(80),
        tags: z.array(z.string().max(8)).max(6),
      }),
    )
    .min(3)
    .max(3),
});
export type CharacterSeedOutput = z.infer<typeof CharacterSeedSchema>;

/** 业务规则：3 张卡必须覆盖 hero / villain / ally */
export function assertRolesCovered(out: CharacterSeedOutput): void {
  const roles = new Set(out.characters.map((c) => c.roleType));
  const required = ["hero", "villain", "ally"];
  for (const r of required) {
    if (!roles.has(r as (typeof CHARACTER_ROLES)[number])) {
      throw new Error(
        `character roles must cover hero/villain/ally, missing: ${r}`,
      );
    }
  }
}

export const characterSeedJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["characters"],
  properties: {
    characters: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "name",
          "roleType",
          "intro",
          "motivation",
          "flaw",
          "appearance",
          "tags",
        ],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 20 },
          roleType: { type: "string", enum: [...CHARACTER_ROLES] },
          intro: { type: "string", minLength: 20, maxLength: 120 },
          motivation: { type: "string", minLength: 10, maxLength: 80 },
          flaw: { type: "string", minLength: 6, maxLength: 60 },
          appearance: { type: "string", minLength: 10, maxLength: 80 },
          tags: {
            type: "array",
            maxItems: 6,
            items: { type: "string", maxLength: 8 },
          },
        },
      },
    },
  },
};

// ===== onboard_three_act =====================================================
// 三幕骨架 + 三个卷标题（commit 时落到 Volume × 3 的 description / title）
// max 从 500 放宽到 700：prompt 的目标区间是 220-400 字，但模型对中文字数的
// 自我计数很不准，贴着 500 写时约 1/5 概率越界被 zod 拒 → 白跑一次反馈式重试。
// 这三段最终落到 Volume.description（text 列，无存储约束），宁可多收 200 字，
// 也好过把一份质量更好的大纲判失败。
export const ThreeActSchema = z.object({
  act1: z.string().min(150).max(700),
  act2: z.string().min(150).max(700),
  act3: z.string().min(150).max(700),
  act1Title: z.string().min(2).max(20),
  act2Title: z.string().min(2).max(20),
  act3Title: z.string().min(2).max(20),
});
export type ThreeActOutput = z.infer<typeof ThreeActSchema>;

export const threeActJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["act1", "act2", "act3", "act1Title", "act2Title", "act3Title"],
  properties: {
    act1: { type: "string", minLength: 150, maxLength: 700 },
    act2: { type: "string", minLength: 150, maxLength: 700 },
    act3: { type: "string", minLength: 150, maxLength: 700 },
    act1Title: { type: "string", minLength: 2, maxLength: 20 },
    act2Title: { type: "string", minLength: 2, maxLength: 20 },
    act3Title: { type: "string", minLength: 2, maxLength: 20 },
  },
};

// ===== onboard_chapter1_outline ==============================================
export const Chapter1OutlineSchema = z.object({
  summary: z.string().min(40).max(200),
});
export type Chapter1OutlineOutput = z.infer<typeof Chapter1OutlineSchema>;

export const chapter1OutlineJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["summary"],
  properties: {
    summary: { type: "string", minLength: 40, maxLength: 200 },
  },
};

// ----- Schema 注册表（用 type 索引）-----
export const SCHEMAS = {
  onboard_titles: {
    zod: TitlesSchema,
    json: titlesJsonSchema,
    name: "OnboardTitles",
  },
  onboard_world_seed: {
    zod: WorldSeedSchema,
    json: worldSeedJsonSchema,
    name: "OnboardWorldSeed",
  },
  onboard_character_seed: {
    zod: CharacterSeedSchema,
    json: characterSeedJsonSchema,
    name: "OnboardCharacterSeed",
  },
  onboard_three_act: {
    zod: ThreeActSchema,
    json: threeActJsonSchema,
    name: "OnboardThreeAct",
  },
  onboard_chapter1_outline: {
    zod: Chapter1OutlineSchema,
    json: chapter1OutlineJsonSchema,
    name: "OnboardChapter1Outline",
  },
} as const;

export type OnboardingTaskType = keyof typeof SCHEMAS;
