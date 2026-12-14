/**
 * Tools 模块的 4 个 prompt builder + zod schema。
 *
 * 设计原则：
 * - 都用 OpenAI json_schema 强约束（提供商不支持时调用方自动 fallback 到 text + zod 校验）
 * - 输出长度可控，免得用户等太久（Tools 是同步 API，不能像 worker 跑 30s+）
 * - prompt 中文友好（中文创作场景），但保留 markdown / 列表结构以便 LLM 输出整齐
 */
import { z } from "zod";
import type {
  ToolCharacterBatchInput,
  ToolInspireSeedsInput,
  ToolOutlineGenInput,
  ToolWorldBatchInput,
} from "@ai-novel/shared";

export interface BuiltPrompt {
  system: string;
  user: string;
  schemaName: string;
  schema: object;
  zod: z.ZodTypeAny;
  temperature: number;
  maxTokens: number;
}

// =============================================================================
// 1) inspire_seeds — 题材 / 调性 / 关键词 → 5-8 条 logline
// =============================================================================

const inspireSeedsSchema = z.object({
  items: z
    .array(
      z.object({
        logline: z.string().min(8).max(160),
        hero: z.string().min(8).max(160),
        conflict: z.string().min(8).max(160),
        tags: z.array(z.string()).min(1).max(6),
      }),
    )
    .min(3)
    .max(8),
});

const inspireSeedsJsonSchema = {
  type: "object",
  properties: {
    items: {
      type: "array",
      minItems: 3,
      maxItems: 8,
      items: {
        type: "object",
        properties: {
          logline: { type: "string", minLength: 8, maxLength: 160 },
          hero: { type: "string", minLength: 8, maxLength: 160 },
          conflict: { type: "string", minLength: 8, maxLength: 160 },
          tags: {
            type: "array",
            minItems: 1,
            maxItems: 6,
            items: { type: "string" },
          },
        },
        required: ["logline", "hero", "conflict", "tags"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};

export function buildInspireSeeds(input: ToolInspireSeedsInput): BuiltPrompt {
  const count = clamp(input.count ?? 5, 3, 8);
  const genre = input.genre?.trim() || "（用户未指定，请你给出适合中文网文的题材）";
  const tone = input.tone?.trim() || "（任意，请自行多样化）";
  // 防御：API 直调时 keywords 可能传成逗号分隔字符串，宽容归一而不是 500
  const kwList = Array.isArray(input.keywords)
    ? input.keywords
    : typeof input.keywords === "string"
      ? String(input.keywords).split(/[,，、\s]+/).filter(Boolean)
      : [];
  const kw = kwList.length > 0 ? kwList.join(" / ") : "（无）";

  const system = `你是中文网文领域的"故事种子工程师"。你的任务是基于题材 / 调性 / 关键词生成可直接打动读者的 logline。

要求：
1. 每条 logline ≤ 40 字，一句话同时讲清三件事：主角想要什么 + 谁/什么挡着 + 失败会失去什么。
   三件事缺一条就不合格。不要写成"讲述了一个关于成长与友情的故事"这类简介腔。
2. logline 里要有一个**具体的反常设定**（一个身份、一件事、一条规矩），
   而不是靠形容词营造气氛。读者要能立刻想象出画面。
3. hero 字段：主角的"反差钩子"，例如"懦弱书生其实是百年前阵亡战神"。
   反差要与冲突相关，不要为反差而反差。
4. conflict 字段：一句话写核心冲突，必须有明确的对抗对象（人、组织、规则或他自己）。
5. tags 字段：3-5 个风格标签，便于读者快速判断。
6. 多样性：${count} 条之间在这四个维度上要明显不同——
   主角处境（占优 / 弱势 / 被困）、对手类型（人 / 制度 / 自己 / 时间）、
   叙事时态（当下 / 复仇往事 / 倒计时）、情绪基调（爽 / 虐 / 悬 / 谐）。
   不要全是"少年成长"或"重生复仇"。
7. 避开已经烂大街的组合（星辰大陆、九品修真、龙傲天打脸、天降系统、废柴逆袭），
   在题材内找没被写滥的切口。

仅输出 JSON，不要解释、不要 markdown。`;

  const user = `题材：${genre}
调性：${tone}
关键词：${kw}
请生成 ${count} 条 logline。`;

  return {
    system,
    user,
    schemaName: "InspireSeedsOutput",
    schema: inspireSeedsJsonSchema,
    zod: inspireSeedsSchema,
    temperature: 0.85,
    maxTokens: 1500,
  };
}

// =============================================================================
// 2) outline_gen — 基于作品五字段 → 多卷多章大纲
// =============================================================================

interface OutlineContext {
  workTitle: string;
  workGenre: string | null;
  workStyle: string | null;
  coreDesire: string | null;
  coreObstacle: string | null;
  coreFlaw: string | null;
  coreConflict: string | null;
  coreCost: string | null;
  /** 已存在的章节（可选，作为衔接前提）。summary 有则带上：只给标题时模型只能凭内核猜剧情 */
  existingChapters: Array<{ number: number; title: string; summary?: string | null }>;
  /** 已有角色：不给的话模型只会写「主角」，也可能另造一个与现有角色同职位的人 */
  characters?: Array<{ name: string; roleType: string; intro: string | null }>;
  /**
   * 已有分卷（按 order）。创建引导会一次建好三卷（三幕），之前生成器不知道它们，
   * 每次都另起新卷：卷一只有 1 章，第 2-10 章的规划却落进了排在卷三后面的「卷四」。
   */
  volumes?: Array<{
    order: number;
    title: string;
    description: string | null;
    targetChapters: number | null;
    writtenChapters: number;
  }>;
}

const outlineGenSchema = z.object({
  volumes: z
    .array(
      z.object({
        number: z.number().int().min(1).max(50),
        title: z.string().min(2).max(40),
        positioning: z.string().min(1).max(300),
        chapters: z
          .array(
            z.object({
              number: z.number().int().min(1).max(5000),
              title: z.string().min(2).max(40),
              logline: z.string().min(1).max(200),
              conflict: z.string().min(1).max(120),
            }),
          )
          .min(3)
          .max(40),
      }),
    )
    .min(1)
    .max(3),
});

const outlineGenJsonSchema = {
  type: "object",
  properties: {
    volumes: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: {
        type: "object",
        properties: {
          number: { type: "integer", minimum: 1, maximum: 50 },
          title: { type: "string", minLength: 2, maxLength: 40 },
          positioning: { type: "string", minLength: 1, maxLength: 300 },
          chapters: {
            type: "array",
            minItems: 3,
            maxItems: 40,
            items: {
              type: "object",
              properties: {
                number: { type: "integer", minimum: 1, maximum: 5000 },
                title: { type: "string", minLength: 2, maxLength: 40 },
                logline: { type: "string", minLength: 1, maxLength: 200 },
                conflict: { type: "string", minLength: 1, maxLength: 120 },
              },
              required: ["number", "title", "logline", "conflict"],
              additionalProperties: false,
            },
          },
        },
        required: ["number", "title", "positioning", "chapters"],
        additionalProperties: false,
      },
    },
  },
  required: ["volumes"],
  additionalProperties: false,
};

export function buildOutlineGen(
  input: ToolOutlineGenInput,
  ctx: OutlineContext,
): BuiltPrompt {
  const volCount = clamp(input.volumeCount ?? 1, 1, 3);
  const chPerVol = clamp(input.chaptersPerVolume ?? 10, 3, 30);
  const totalCh = volCount * chPerVol;

  const existingNote =
    ctx.existingChapters.length > 0
      ? `\n现有章节（请从第 ${ctx.existingChapters.length + 1} 章开始续写）：\n${ctx.existingChapters
          .slice(-5)
          .map((c) => `  ${c.number}. ${c.title}${c.summary ? `：${c.summary.slice(0, 120)}` : ""}`)
          .join("\n")}`
      : "";
  const charNote = ctx.characters?.length
    ? `\n已有角色（大纲里用名字称呼，不要写「主角」；新增角色不要与他们重名或同职位）：\n${ctx.characters
        .slice(0, 12)
        .map((c) => `  - ${c.name}（${ROLE_ZH[c.roleType] ?? c.roleType}）${c.intro ? "：" + c.intro.slice(0, 50) : ""}`)
        .join("\n")}`
    : "";

  // 续写落点：最后一章所在的卷；作品还没有章时落在第一卷
  const vols = ctx.volumes ?? [];
  const lastVolIdx = (() => {
    for (let i = vols.length - 1; i >= 0; i--) if (vols[i].writtenChapters > 0) return i;
    return 0;
  })();
  const volumeNote = vols.length
    ? `\n已有分卷（按顺序；number 即卷序号）：\n${vols
        .map(
          (v, i) =>
            `  ${i + 1}. ${v.title}（已写 ${v.writtenChapters} 章${v.targetChapters ? ` / 计划 ${v.targetChapters} 章` : ""}）${v.description ? "：" + v.description.slice(0, 160) : ""}`,
        )
        .join("\n")}
接续规则：第一卷请输出第 ${lastVolIdx + 1} 卷「${vols[lastVolIdx].title}」**剩下的章节**——number 填 ${lastVolIdx + 1}，title 沿用原卷名，
章节按这一卷的描述往下推进；若要生成多卷，后面的卷依次对应已有的第 ${lastVolIdx + 2}、${lastVolIdx + 3}… 卷（沿用卷名、按描述展开），
超出已有卷数才新起一卷。不要把已有卷的情节挪到别的卷里去写。`
    : "";

  const system = `你是中文网文资深策划，擅长把作品的"故事内核"展开成可执行的 N 卷 M 章大纲。

结构要求：
1. 三幕：开局抓人 → 中段连续打脸 / 升级 / 转折 → 终局收束（每卷自成节拍）。
2. 章与章之间是**因果链**，不是流水账：后一章发生的事，起因要能在前一章找到。
   禁止用"与此同时""数日之后"这类时间推进来串场。
3. 每章只处理一件主事，不要一章塞三条线。
4. 节奏：每 3-5 章一个小爆点，每卷末必有一个不可逆的大转折（有人死 / 身份暴露 / 关系破裂）。
5. 主角要在大约每 3 章做出一次主动选择，且一次比一次代价大；不要让他一路被动挨打。

字段要求：
6. logline 必须包含三段："主角做了什么 + 遇到什么阻力 + 章末停在哪个悬念"。
   写具体事件，不要写"实力继续提升""感情逐渐升温"这种进度条。
7. conflict 写"本章主要对抗对象"，可以是人 / 势力 / 心魔 / 自然，要具体到名字或身份。
8. 章节标题 ≤ 12 字，要有戏感（不要"第一章""新的开始"这种功能名），不用生僻字。
9. 卷标题 ≤ 12 字，紧扣本卷戏剧重心，不写"上卷 / 第一部"这类无信息词。

一致性要求：
10. 紧贴用户给出的"主角欲望 / 阻碍 / 缺陷 / 核心冲突 / 失败代价"，不要另起炉灶塞新设定。
11. 如果下方列出了现有章节，新大纲必须承接它们的既有状态，不要重复已经发生过的事。
12. 章节 number 从 ${ctx.existingChapters.length + 1} 开始连续递增，不许跳号或重号。

输出结构（**即使只生成 1 卷，也必须包在 volumes 数组里**，不要把章节直接放在根级）：
{
  "volumes": [
    {
      "number": 1,
      "title": "卷标题",
      "positioning": "本卷定位",
      "chapters": [
        { "number": ${ctx.existingChapters.length + 1}, "title": "章标题", "logline": "…", "conflict": "…" }
      ]
    }
  ]
}

仅输出 JSON。`;

  const fields = [
    `作品：${ctx.workTitle}`,
    ctx.workGenre ? `题材：${ctx.workGenre}` : null,
    ctx.workStyle ? `风格：${ctx.workStyle}` : null,
    ctx.coreDesire ? `主角欲望：${ctx.coreDesire}` : null,
    ctx.coreObstacle ? `外部阻碍：${ctx.coreObstacle}` : null,
    ctx.coreFlaw ? `内心缺陷：${ctx.coreFlaw}` : null,
    ctx.coreConflict ? `核心冲突：${ctx.coreConflict}` : null,
    ctx.coreCost ? `失败代价：${ctx.coreCost}` : null,
  ].filter(Boolean) as string[];

  const user = `${fields.join("\n")}${charNote}${volumeNote}${existingNote}

${input.hint ? `用户附加指引：${input.hint}\n` : ""}
请生成 ${volCount} 卷，每卷 ${chPerVol} 章（共 ${totalCh} 章）的大纲。`;

  return {
    system,
    user,
    schemaName: "OutlineGenOutput",
    schema: outlineGenJsonSchema,
    zod: outlineGenSchema,
    temperature: 0.7,
    // 每章要写 title + logline（三段式）+ conflict，实测约 150-160 tokens/章。
    // 旧的 100 tokens/章 在 10 章时就用掉 90% 预算，章数一多必被 finish_reason=length 截断。
    maxTokens: Math.min(8000, totalCh * 160 + 1200),
  };
}

// =============================================================================
// 3) world_batch — 题材 + 主题 → 8-12 条世界规则
// =============================================================================

const worldBatchSchema = z.object({
  rules: z
    .array(
      z.object({
        title: z.string().min(2).max(40),
        category: z.enum(["power", "race", "geo", "rule", "history"]),
        summary: z.string().min(8).max(160),
        desc: z.string().min(20).max(800),
      }),
    )
    .min(4)
    .max(12),
});

const worldBatchJsonSchema = {
  type: "object",
  properties: {
    rules: {
      type: "array",
      minItems: 4,
      maxItems: 12,
      items: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 2, maxLength: 40 },
          category: {
            type: "string",
            enum: ["power", "race", "geo", "rule", "history"],
          },
          summary: { type: "string", minLength: 8, maxLength: 160 },
          desc: { type: "string", minLength: 20, maxLength: 800 },
        },
        required: ["title", "category", "summary", "desc"],
        additionalProperties: false,
      },
    },
  },
  required: ["rules"],
  additionalProperties: false,
};

// =============================================================================
// 绑定作品时的「本书现状」——world_batch / character_batch 共用
// =============================================================================

/** 生成设定 / 角色时，目标作品里已经有的东西。不传 = 不绑作品，自由发挥 */
export interface WorkToolCtx {
  workTitle: string;
  workGenre: string | null;
  workStyle: string | null;
  coreConflict: string | null;
  coreDesire: string | null;
  characters: Array<{ name: string; roleType: string; intro: string | null }>;
  worldEntries: Array<{ title: string; category: string; summary: string | null }>;
}

const ROLE_ZH: Record<string, string> = {
  hero: "主角",
  heroine: "女主",
  villain: "反派",
  ally: "盟友",
  mystery: "神秘角色",
  other: "配角",
};

function clip(s: string | null | undefined, n: number): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

function workCtxBlock(ctx: WorkToolCtx): string {
  const lines = [`作品：《${ctx.workTitle}》`];
  if (ctx.workGenre) lines.push(`题材：${ctx.workGenre}${ctx.workStyle ? ` · ${ctx.workStyle}` : ""}`);
  if (ctx.coreDesire) lines.push(`主角想要：${clip(ctx.coreDesire, 80)}`);
  if (ctx.coreConflict) lines.push(`核心冲突：${clip(ctx.coreConflict, 80)}`);
  if (ctx.characters.length > 0) {
    lines.push("已有角色：");
    for (const c of ctx.characters) {
      lines.push(`- ${c.name}（${ROLE_ZH[c.roleType] ?? c.roleType}）${c.intro ? "：" + clip(c.intro, 50) : ""}`);
    }
  }
  if (ctx.worldEntries.length > 0) {
    lines.push("已有设定：");
    for (const w of ctx.worldEntries) {
      lines.push(`- ${w.title}${w.summary ? "：" + clip(w.summary, 50) : ""}`);
    }
  }
  return lines.join("\n");
}

// =============================================================================
export function buildWorldBatch(
  input: ToolWorldBatchInput,
  ctx?: WorkToolCtx,
): BuiltPrompt {
  const count = clamp(input.count ?? 8, 4, 12);
  const cats =
    input.categories && input.categories.length > 0
      ? input.categories.join(" / ")
      : "power / race / geo / rule / history（请均衡分布）";

  const system = `你是中文奇幻 / 武侠 / 科幻世界观设计师，擅长在 30 分钟内为一本网文搭好骨架。
分类：
- power: 力量体系（修真品阶 / 异能等级 / 科技分级）
- race: 种族 / 阵营
- geo: 地理 / 势力 / 城邦
- rule: 江湖规矩 / 禁忌 / 律法
- history: 历史事件 / 传说 / 远古秘辛

判断标准：一条规则值不值得写，只看它**会不会逼角色做出艰难的选择**。
只解释世界怎么运转、却不制造两难的规则（"大陆分为四国""修为分九个境界"）一律不要。

要求：
1. 每条规则的 title 要像书里的行话（"血誓不离 / 三大剧门 / 镌名秘术"），
   不要写成说明书条目（"魔法系统""等级设定"）。
2. summary：一句话讲明白这条规则在故事里造成什么麻烦。用陈述句写给作者看（它会显示在设定卡片上、也会作为 AI 上下文），不要写成角色台词，不要加引号。
3. desc：100-200 字，必须齐三件事——
   约束（它禁止或强制什么）+ 代价（违反或使用它要付出什么具体且不可逆的东西）
   + 缺口（什么条件下能绕过；缺口是剧情入口，没有缺口的规则是死规则）。
   有余力再补一句它为什么存在的历史钩子。
4. ${count} 条要能彼此咬合：一条的缺口正好是另一条的代价，power 用到 race，rule 引用 history。
   不要写成互不相干的 ${count} 个条目。
5. 不要照搬已有作品（修真九品 / 学院分院制 / 查克拉 / 原力等），换个组合。
6. 规则要与题材相符：古代背景不出现现代科技概念，科幻背景不用玄学措辞。
仅输出 JSON。`;

  const genre = input.genre?.trim() || ctx?.workGenre || "（任意）";
  const bookPart = ctx
    ? `【这些规则要放进一本已经在写的书】
${workCtxBlock(ctx)}

对这本书的硬性要求：
- 每一条都必须是**新规则**，已有设定不要再输出一遍；也不要换个名字讲同一件事。新规则要能和已有设定、已有角色咬合。
- 不得与已有设定矛盾；已有设定里提到的事物可以直接引用。
- 优先给已有角色制造两难，而不是另起炉灶写一套与他们无关的体系。

`
    : "";
  const user = `${bookPart}题材：${genre}
主题：${input.theme?.trim() || "（任意）"}
覆盖分类：${cats}
请生成 ${count} 条规则。`;

  return {
    system,
    user,
    schemaName: "WorldBatchOutput",
    schema: worldBatchJsonSchema,
    zod: worldBatchSchema,
    temperature: 0.75,
    maxTokens: 4000,
  };
}

// =============================================================================
// 4) character_batch — 题材 + 提示 + 角色坐标 → N 个角色
// =============================================================================

const characterBatchSchema = z.object({
  characters: z
    .array(
      z.object({
        name: z.string().min(1).max(20),
        roleType: z.enum(["hero", "heroine", "villain", "ally", "mystery", "other"]),
        intro: z.string().min(8).max(160),
        motivation: z.string().min(8).max(160),
        appearance: z.string().min(8).max(160),
        tags: z.array(z.string()).min(1).max(6),
      }),
    )
    // 上限与 UI「角色坐标」保持一致（6 类 × 单格 ≤6，service 端总数 cap 20）
    .min(1)
    .max(20),
});

const characterBatchJsonSchema = {
  type: "object",
  properties: {
    characters: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 20 },
          roleType: {
            type: "string",
            enum: ["hero", "heroine", "villain", "ally", "mystery", "other"],
          },
          intro: { type: "string", minLength: 8, maxLength: 160 },
          motivation: { type: "string", minLength: 8, maxLength: 160 },
          appearance: { type: "string", minLength: 8, maxLength: 160 },
          tags: {
            type: "array",
            minItems: 1,
            maxItems: 6,
            items: { type: "string" },
          },
        },
        required: [
          "name",
          "roleType",
          "intro",
          "motivation",
          "appearance",
          "tags",
        ],
        additionalProperties: false,
      },
    },
  },
  required: ["characters"],
  additionalProperties: false,
};

export function buildCharacterBatch(
  input: ToolCharacterBatchInput,
  ctx?: WorkToolCtx,
): BuiltPrompt {
  const composition =
    input.composition && input.composition.length > 0
      ? input.composition
      : ([
          { roleType: "hero", count: 1 },
          { roleType: "villain", count: 1 },
          { roleType: "ally", count: 2 },
          { roleType: "other", count: 2 },
        ] as ToolCharacterBatchInput["composition"]);

  const total = (composition ?? []).reduce(
    (sum, c) => sum + clamp(c.count, 0, 6),
    0,
  );
  const compStr = (composition ?? [])
    .map((c) => `${c.roleType} × ${clamp(c.count, 0, 6)}`)
    .join(" / ");

  const system = `你是中文网文角色卡设计师。你的任务是按"角色坐标分布"批量生成角色卡。

字段要求：
1. name：2-3 字中文，名字气质要随题材走（古风用雅字，现代用常见姓名，科幻可带代号感），
   避免"小明 / 张三"这类占位名，避免生僻字，${total} 个角色不要都用同一个姓。
2. intro：30-50 字，讲清"身份 + 出身 + 他现在的处境"，处境比标签更重要。
3. motivation：30-50 字，讲"想要什么 + 为什么非要不可"。
   必须能推动行动，"想变强""想活下去"这类空愿望不合格，要有具体对象和时限感。
4. appearance：30-50 字写 2-3 个可辨识特征，其中一个要与他的经历有关
   （"右手虎口一层旧茧"胜过"面容俊美"）。不要通用美貌描述。
5. tags：3-5 个性格 / 设定关键词，写名词或短语，不要形容词堆砌。
6. roleType 必须严格按用户给的坐标，数量不能多不能少。

群像要求：
7. 这 ${total} 个角色是一张关系网，不是 ${total} 份独立简历：
   写的时候要让他们的目标互相牵扯——至少两组角色想要的东西是互斥的。
8. 盟友也要有和主角冲突的理由；反派要有一条自己说得通的道理，不要"为恶而恶"。
9. 主角 (hero) 必须带一个会实际拖累他的缺陷，不是"太善良"这种假缺陷。
10. 角色之间不要功能重复（两个信息源、两个打手），每个人在结构上解决不同的问题。
仅输出 JSON。`;

  const genre = input.genre?.trim() || ctx?.workGenre || "（任意）";
  const bookPart = ctx
    ? `【这些角色要加进一本已经在写的书】
${workCtxBlock(ctx)}

对这本书的硬性要求：
- 坐标里的每个名额都必须是**新角色**：已有角色不要再输出一遍。
  坐标要的是主角 / 反派而书里已经有了，就写一个同一定位的新人（第二主角、另一股反派势力），不要把现有的那位重抄进来。
- 不得与已有角色同名，也不要与主要角色同姓——除非你明确把他写成那人的亲属，并在 intro 里写清关系。
- 不要复制已有角色的职能或身份（已有一个王府长史，就不要再造一个长史或类似的掌权管事）。
- 每个新角色的 intro 或 motivation 里至少要和一个已有角色或已有设定发生关系，写出具体是谁。
- 不得与已有设定矛盾。

`
    : "";
  const user = `${bookPart}题材：${genre}
${input.hint ? `附加提示：${input.hint}\n` : ""}角色坐标：${compStr}（共 ${total} 个）
请生成 ${total} 个角色，roleType 严格按上述坐标。`;

  return {
    system,
    user,
    schemaName: "CharacterBatchOutput",
    schema: characterBatchJsonSchema,
    zod: characterBatchSchema,
    temperature: 0.8,
    // 20 个角色 × ~150 token/卡 + JSON 结构开销
    maxTokens: 6000,
  };
}

// =============================================================================
function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

// =============================================================================
// 5) core_suggest — 一句话故事 → 故事五字段 + 题材 / 风格 / 标签
// =============================================================================

const CORE_GENRES = ["xuanhuan", "xianxia", "scifi", "fantasy", "urban", "history", "mystery", "wuxia"] as const;
const CORE_STYLES = ["classic", "literary", "cinematic", "humorous", "epic", "deep"] as const;

const coreField = z.string().min(6).max(120);
const coreSuggestSchema = z.object({
  desire: coreField,
  obstacle: coreField,
  flaw: coreField,
  conflict: coreField,
  cost: coreField,
  genre: z.enum(CORE_GENRES),
  style: z.enum(CORE_STYLES),
  tags: z.array(z.string().min(1).max(8)).min(2).max(4),
});

const coreStr = { type: "string", minLength: 6, maxLength: 120 };
const coreSuggestJsonSchema = {
  type: "object",
  properties: {
    desire: coreStr,
    obstacle: coreStr,
    flaw: coreStr,
    conflict: coreStr,
    cost: coreStr,
    genre: { type: "string", enum: [...CORE_GENRES] },
    style: { type: "string", enum: [...CORE_STYLES] },
    tags: { type: "array", minItems: 2, maxItems: 4, items: { type: "string", minLength: 1, maxLength: 8 } },
  },
  required: ["desire", "obstacle", "flaw", "conflict", "cost", "genre", "style", "tags"],
  additionalProperties: false,
};

export function buildCoreSuggest(input: { oneLiner: string }): BuiltPrompt {
  const system = `你是网文开书策划。作者只给了一句话故事，请替他把「故事五字段」写出来，作为他改写的起点。

五字段（每项 15-50 字，写具体的人、物、事，不要写抽象口号）：
- desire 主角欲望：他具体想得到什么，有明确对象（"查清铜钱从哪来"，不是"追寻真相"）。
- obstacle 外部阻碍：谁 / 什么在挡他，写出具体的人或势力。
- flaw 内心缺陷：会实际拖累他的性格弱点，且与欲望相互撕扯；不要"太善良""太执着"这种假缺陷。
- conflict 核心冲突：欲望与缺陷 / 阻碍之间的两难，一句话写出他必须在什么之间做选择。
- cost 失败代价：他失败会失去什么具体的东西，要疼。

只从这句话能推出的方向去写，不要加入与它矛盾的设定；它没说的细节可以补，但要贴着它的气质。

另外给出：
- genre 题材代码：xuanhuan 玄幻 / xianxia 仙侠 / scifi 科幻 / fantasy 奇幻 / urban 都市 / history 历史 / mystery 悬疑 / wuxia 武侠，选最贴的一个。
- style 风格代码：classic 经典网文（节奏快、爽点密）/ literary 文学风 / cinematic 电影感 / humorous 轻松幽默 / epic 史诗厚重 / deep 深沉内敛。
- tags：2-4 个贴合这个故事的短标签（每个 2-6 字，如「民国」「入殓师」「连环案」），不要写「热血」「爽文」这种通用词。
仅输出 JSON。`;
  return {
    system,
    user: `一句话故事：${input.oneLiner.trim()}`,
    schemaName: "CoreSuggestOutput",
    schema: coreSuggestJsonSchema,
    zod: coreSuggestSchema,
    temperature: 0.7,
    maxTokens: 900,
  };
}
