/**
 * §19.5 7 个 inspire prompt builder + zod schema。
 *
 * 全部走 JSON（response_format=json_schema），用 runAnalyzeLLM 做 1 次反馈式重试。
 *
 * 输出形态对应 @ai-novel/shared 的 Inspire*Output / StuckSuggestionsOutput。
 */
import { z } from "zod";
import type { PromptBuildResult } from "./types";
import type { InspireContext } from "../services/inspire-context";
import { ANTI_CLICHE_RULES, punctuationRules } from "./style-guard";

/**
 * 部分 inspire 候选（开场段落、金句）会被用户一键插进正文，
 * 所以这两类必须和 continue / rewrite 受同一套文风约束，否则插进去一眼假。
 */
function insertableGuard(ctx: InspireContext): string {
  return `${punctuationRules(ctx.quoteStyle ?? "curly")}
${ANTI_CLICHE_RULES}`;
}

/**
 * 引号规则放在每个 inspire 任务的 user 开头：开场、金句、反派台词、反转都可能带对话，
 * 而 INSERTABLE_PROSE_GUARD 里写死的是 “”。本书用「」时这一行覆盖它。
 */
function quoteLine(ctx: InspireContext): string {
  return ctx.quoteStyle === "corner"
    ? "【引号】本书对话一律用直角引号「」（嵌套用『』）。你输出的所有对话、台词都必须用「」，不要用 “”。\n\n"
    : "";
}

export type InspireTaskType =
  | "inspire_openings"
  | "inspire_event"
  | "inspire_villain"
  | "inspire_supporting"
  | "inspire_punchline"
  | "inspire_twist"
  | "stuck_suggestions";

export interface InspirePromptInput {
  context: InspireContext;
  hint: string | null;
}

export interface InspireBuilderResult {
  prompt: PromptBuildResult;
  schema: z.ZodTypeAny;
}

interface InspireBuilder {
  build(input: InspirePromptInput): InspireBuilderResult;
}

// ---------------------------------------------------------------------------
// 公共
// ---------------------------------------------------------------------------

const ROLE_ZH: Record<string, string> = {
  hero: "主角", heroine: "女主", villain: "反派", ally: "盟友", mystery: "神秘角色", other: "配角",
};

function commonHeader(ctx: InspireContext): string {
  return `${quoteLine(ctx)}《${ctx.workTitle}》
- 类型：${ctx.workMeta.genre || "未设"}
- 风格：${ctx.workMeta.style || "未设"}${ctx.workMeta.tags.length ? `\n- 标签：${ctx.workMeta.tags.slice(0, 6).join("、")}` : ""}
- 主角欲望：${ctx.workCore.desire || "（未设）"}
- 外部阻碍：${ctx.workCore.obstacle || "（未设）"}
- 内心缺陷：${ctx.workCore.flaw || "（未设）"}
- 核心冲突：${ctx.workCore.conflict || "（未设）"}
- 失败代价：${ctx.workCore.cost || "（未设）"}
- 当前章：第${ctx.chapter.number}章《${ctx.chapter.title}》（全书共 ${ctx.progress.total} 章，本章是第 ${ctx.progress.current} 章）
- 章节目标：${ctx.chapter.goal || "（未设）"}
- 当前节奏：${ctx.chapter.pacingLabel || "（未标）"}
- 本章进度：${ctx.chapter.tailExcerpt ? "已开写" : "尚未动笔（空章）"}

已存在角色（新候选不要与这些重名，也不要与他们的身份 / 职位重复；称呼他们时性别要与简介一致）：
${
  ctx.characters.length
    ? ctx.characters
        .map(
          (c) =>
            `- ${c.name}（${ROLE_ZH[c.roleType] ?? c.roleType}）${c.intro ? "：" + c.intro.slice(0, 60) : ""}${c.desire ? "；动机：" + c.desire : ""}`,
        )
        .join("\n")
    : "（无）"
}

世界规则（候选要能挂到这些设定上，不要另造新体系）：
${
  ctx.worldRules.length
    ? ctx.worldRules
        .map((r) => `- ${r.title}（${r.category}）：${r.summary || ""}`)
        .join("\n")
    : "（无，可自由发挥但不要引入过重的新设定）"
}

已有人物关系（新候选要接进这张网，不要另起一摊；标【暗线】的读者尚不知情）：
${
  ctx.relations.length
    ? ctx.relations
        .map(
          (r) =>
            `- ${r.fromName} → ${r.toName}：${r.type}${r.visible ? "" : "【暗线】"}`,
        )
        .join("\n")
    : "（无）"
}

未回收伏笔（优先呼应这些，不要与之矛盾）：
${
  ctx.openForeshadows.length
    ? ctx.openForeshadows
        .map((f) => `- ${f.title}（重要度 ${f.importance}）`)
        .join("\n")
    : "（无）"
}

所有候选都必须服务于上面这本书的设定，不要给放在任何小说里都成立的通用答案。`;
}

function tailHint(ctx: InspireContext): string {
  return ctx.chapter.tailExcerpt
    ? `\n章节末尾片段（仅做参考）：\n${ctx.chapter.tailExcerpt}`
    : "";
}

// ---------------------------------------------------------------------------
// 1) inspire_openings — 5 个章节开场
// ---------------------------------------------------------------------------

const OpeningsSchema = z.object({
  items: z
    .array(
      z.object({
        title: z.string().min(2).max(30),
        opening: z.string().min(40).max(220),
        hook: z.string().min(5).max(60),
      }),
    )
    .length(5),
});

export const inspireOpeningsBuilder: InspireBuilder = {
  build(input): InspireBuilderResult {
    const { context: ctx, hint } = input;
    const system = `你是网文章节开场设计师。给作者 5 个本章可用的开场段落候选。

5 条要走 5 条不同的路（每条一个，不要重复）：
1. 动作切入——从一个正在发生的动作中间开始
2. 对话切入——用一句没头没尾但信息量大的台词开场
3. 异常切入——一个不该出现的东西出现了
4. 时空跳切——换地点或换时间，读者要自己补上中间发生了什么
5. 视角切换——从另一个人的眼睛看主角

硬性要求：
- opening 80-150 字，可直接粘进正文，与作品已建立的人称 / 时态 / 语气一致。
- 【禁止铺垫式开场】不要从天气、赶路、起床、回忆往事开始；第一句就要有事在发生。
- 不要在开场里解释设定或交代背景，让读者带着疑问往下读。
- 不要与"章节末尾片段"里已经写过的内容重复（那是本章已有正文）。
- 要贴合本章目标与当前节奏标签。
- hook：一句话告诉作者这条开场能勾起什么悬念，写给作者看，不进正文。
- title 10-15 字，概括这条开场的路数。${hint ? `\n用户偏好（优先级最高）：${hint.trim()}` : ""}

${insertableGuard(ctx)}

只返回 JSON：
{ "items": [ { "title": "...", "opening": "...", "hook": "..." } x5 ] }`;
    const user = `${commonHeader(ctx)}${tailHint(ctx)}`;
    return {
      schema: OpeningsSchema,
      prompt: {
        system,
        user,
        responseFormatKind: "json_schema",
        jsonSchemaName: "InspireOpenings",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["items"],
          properties: {
            items: {
              type: "array",
              minItems: 5,
              maxItems: 5,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["title", "opening", "hook"],
                properties: {
                  title: { type: "string" },
                  opening: { type: "string" },
                  hook: { type: "string" },
                },
              },
            },
          },
        },
        temperature: 0.85,
        // 5 条 × (title+opening+hook) 按 schema 上限约 1400 tokens，留出余量防截断
        maxTokens: 2200,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// 2) inspire_event — 5 个突发事件
// ---------------------------------------------------------------------------

const EventSchema = z.object({
  items: z
    .array(
      z.object({
        event: z.string().min(8).max(80),
        why: z.string().min(10).max(120),
        impact: z.string().min(10).max(120),
      }),
    )
    .length(5),
});

export const inspireEventBuilder: InspireBuilder = {
  build(input): InspireBuilderResult {
    const { context: ctx, hint } = input;
    const system = `你是网文剧情师。给当前章节 5 个"现在就能塞进去的突发事件"候选。

5 条各占一类，不许重复：外部冲突 / 内部转折 / 环境异变 / 第三方介入 / 信息揭露。

硬性要求：
- 事件必须能接在「章节末尾片段」之后立刻发生，不需要额外铺垫、不需要跳时间。
- why 要从**已有的设定或伏笔**里找依据（某个角色的动机、某条世界规则、某个未回收的线），
  说清「为什么偏偏是现在」。找不到依据的事件就是硬塞，换一个。
- impact 要具体到「谁的处境变了、变成什么样」，不要写「让剧情更精彩」这类空话。
- 事件要给主角制造**选择**，而不只是麻烦：他必须在两个都不太好的选项里挑一个。
- 【长度上限，超了会被判失败】event ≤ 60 字，why ≤ 80 字，impact ≤ 80 字。
  这是给作者看的提案卡片，写要点即可，不要展开成小作文，不要替作者把剧情写出来。

⚠ 禁止这些老套：主角突然觉醒 / 神秘老者出现 / 天降系统 / 突然下雨渲染气氛 /
反派恰好路过 / 主角昏迷醒来发现一切都变了。${hint ? `\n用户偏好（优先级最高）：${hint.trim()}` : ""}

只返回 JSON：
{ "items": [ { "event": "...", "why": "...", "impact": "..." } x5 ] }`;
    const user = `${commonHeader(ctx)}${tailHint(ctx)}`;
    return {
      schema: EventSchema,
      prompt: {
        system,
        user,
        responseFormatKind: "json_schema",
        jsonSchemaName: "InspireEvent",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["items"],
          properties: {
            items: {
              type: "array",
              minItems: 5,
              maxItems: 5,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["event", "why", "impact"],
                properties: {
                  event: { type: "string" },
                  why: { type: "string" },
                  impact: { type: "string" },
                },
              },
            },
          },
        },
        temperature: 0.85,
        // 5 条 × (event+why+impact) 按 schema 上限估算约 1600 tokens，
        // 旧值 1200 会在模型写满时被 finish_reason=length 截断 → JSON 解析必失败
        maxTokens: 2200,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// 3) inspire_villain — 3 个反派候选
// ---------------------------------------------------------------------------

const VillainSchema = z.object({
  items: z
    .array(
      z.object({
        name: z.string().min(2).max(20),
        motive: z.string().min(10).max(150),
        weapon: z.string().min(5).max(100),
        twist: z.string().min(10).max(150),
      }),
    )
    .length(3),
});

export const inspireVillainBuilder: InspireBuilder = {
  build(input): InspireBuilderResult {
    const { context: ctx, hint } = input;
    const existing = ctx.characters.map((c) => c.name).join("、") || "无";
    const system = `你是网文反派设计师。给当前作品 3 个反派候选。

3 条走 3 种不同的关系类型：
① 对手——和主角想要同一样东西，正面争夺
② 阴影——主角如果当初选了另一条路就会变成的人
③ 反讽——他做的是对的事，只是手段让主角无法接受

字段要求：
- name 2-3 字，符合本书题材语感，不能与现有角色重名（已有：${existing}）。
- motive 必须自洽到"换我是他我也会这么干"的程度：写清他要什么 + 他凭什么觉得自己有理。
  "为恶而恶""想毁灭世界""天生疯批"一律不接受。
- weapon 是他对付主角的具体杀手锏——一项能力、一层关系、一条把柄或一个信息差，
  且必须刚好卡在主角的缺陷或软肋上，不要写成单纯的战力碾压。
- twist 是与主角的隐藏关联（亲缘 / 镜像 / 共同过去 / 曾经的恩情），揭晓时要能重新解释他此前的行为。
- 三个反派要处在不同层级（眼前的、幕后的、根源的），不要三个都是同一档次的对手。
- 位置不撞车：先看「已存在角色」里每个人占着什么身份和资源（谁掌着门籍、谁管着卷宗、谁握着证物），
  新反派必须从书里还没人占的位置出手——换一个机构、换一种资源、或站在现有势力的外面。
  不要写成「另一个替王府做某事的人」这种已有角色的翻版；motive 开头先用半句交代他的身份。
- 不要与已有角色同姓，除非 twist 就是写他们的亲缘。${hint ? `\n用户偏好（优先级最高）：${hint.trim()}` : ""}

只返回 JSON：
{ "items": [ { "name": "...", "motive": "...", "weapon": "...", "twist": "..." } x3 ] }`;
    const user = `${commonHeader(ctx)}`;
    return {
      schema: VillainSchema,
      prompt: {
        system,
        user,
        responseFormatKind: "json_schema",
        jsonSchemaName: "InspireVillain",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["items"],
          properties: {
            items: {
              type: "array",
              minItems: 3,
              maxItems: 3,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "motive", "weapon", "twist"],
                properties: {
                  name: { type: "string" },
                  motive: { type: "string" },
                  weapon: { type: "string" },
                  twist: { type: "string" },
                },
              },
            },
          },
        },
        temperature: 0.9,
        // 3 条 × (motive+weapon+twist) 按 schema 上限约 1100 tokens，1200 太贴边
        maxTokens: 1800,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// 4) inspire_supporting — 5 个配角候选
// ---------------------------------------------------------------------------

const SupportingSchema = z.object({
  items: z
    .array(
      z.object({
        name: z.string().min(2).max(20),
        role: z.string().min(2).max(40),
        hook: z.string().min(8).max(120),
      }),
    )
    .length(5),
});

export const inspireSupportingBuilder: InspireBuilder = {
  build(input): InspireBuilderResult {
    const { context: ctx, hint } = input;
    const existing = ctx.characters.map((c) => c.name).join("、") || "无";
    const system = `你是网文配角设计师。给 5 个配角候选。

要求：
- name 2-3 字，符合本书题材语感，不能与已有角色重名（已有：${existing}）。
- role 是**功能定位**：这个角色在结构上解决什么问题（信息源 / 施压者 / 镜像 /
  让主角暴露缺陷的人 / 替主角说出他不敢说的话的人 / 道德对照组）。5 条功能不许重复。
- hook 是他"如何进入剧情"的一句话：在什么场合、因为什么事、和谁产生交集。
  必须能接进当前章节的处境，不要写成需要另起一条支线才能登场的人。
- 每个配角都要有一个**自己的目的**，且这个目的与主角只是暂时同路——
  写清他将来可能在哪件事上和主角分道扬镳。
- 不要清一色的忠诚伙伴；至少一个立场可疑，至少一个对主角有意见。${hint ? `\n用户偏好（优先级最高）：${hint.trim()}` : ""}

只返回 JSON：
{ "items": [ { "name": "...", "role": "...", "hook": "..." } x5 ] }`;
    const user = `${commonHeader(ctx)}`;
    return {
      schema: SupportingSchema,
      prompt: {
        system,
        user,
        responseFormatKind: "json_schema",
        jsonSchemaName: "InspireSupporting",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["items"],
          properties: {
            items: {
              type: "array",
              minItems: 5,
              maxItems: 5,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "role", "hook"],
                properties: {
                  name: { type: "string" },
                  role: { type: "string" },
                  hook: { type: "string" },
                },
              },
            },
          },
        },
        temperature: 0.85,
        maxTokens: 1200,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// 5) inspire_punchline — 5 句金句
// ---------------------------------------------------------------------------

const PunchlineSchema = z.object({
  items: z
    .array(
      z.object({
        line: z.string().min(4).max(80),
        scene: z.string().min(5).max(80),
      }),
    )
    .length(5),
});

export const inspirePunchlineBuilder: InspireBuilder = {
  build(input): InspireBuilderResult {
    const { context: ctx, hint } = input;
    const system = `你是网文金句设计师。给当前作品/章节 5 句可直接塞进文中的金句。

5 句风格分散，各占一种：讽刺 / 决意 / 自嘲 / 冷酷判断 / 克制的深情。

硬性要求：
- 【是台词不是格言】每句都要像某个具体的人在某个具体处境下说出口的话，
  能配上说话人的身份与口吻。抽离场景也成立的"人生道理"一律不要。
- 短句优先（10-30 字最佳）；越短越有力，不要用排比和对仗撑气势。
- 用这个世界里存在的事物打比方，不要出现与题材不符的现代词或外来概念。
- scene 写清"谁、对谁、在什么处境下说"，这样作者才知道往哪塞。

⚠ 禁止：鸡汤（"只要努力就会…"）、"古人云"、翻译腔（"这就是我所谓的…"）、
网络流行语、成功学口号、把道理直接说穿的总结句。${hint ? `\n用户偏好（优先级最高）：${hint.trim()}` : ""}

${insertableGuard(ctx)}

只返回 JSON：
{ "items": [ { "line": "...", "scene": "..." } x5 ] }`;
    const user = `${commonHeader(ctx)}`;
    return {
      schema: PunchlineSchema,
      prompt: {
        system,
        user,
        responseFormatKind: "json_schema",
        jsonSchemaName: "InspirePunchline",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["items"],
          properties: {
            items: {
              type: "array",
              minItems: 5,
              maxItems: 5,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["line", "scene"],
                properties: {
                  line: { type: "string" },
                  scene: { type: "string" },
                },
              },
            },
          },
        },
        temperature: 0.95,
        maxTokens: 1400,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// 6) inspire_twist — 3 个反转
// ---------------------------------------------------------------------------

const TwistSchema = z.object({
  items: z
    .array(
      z.object({
        twist: z.string().min(10).max(150),
        foreshadowNeeded: z.string().min(10).max(150),
      }),
    )
    .length(3),
});

export const inspireTwistBuilder: InspireBuilder = {
  build(input): InspireBuilderResult {
    const { context: ctx, hint } = input;
    const system = `你是网文反转师。给当前作品 3 个可执行的反转。

3 条按量级排开：①小反转（本章内可收）②中反转（数章内回收）③大反转（贯穿全书）。

合格反转的标准：
- 【重读成立】揭晓之后，此前已经写过的情节要能被重新解释一遍，且解释得通——
  而不是简单地推翻前文。会让已写章节变成废稿的反转不要给。
- 【意料之外，情理之中】读者事后要能说"其实早有征兆"，所以 foreshadowNeeded 必须写清：
  在哪一章、借什么细节、埋什么线，且这条线在当时看起来要毫不起眼。
- 【改变处境而非仅改变认知】好反转要让主角接下来的目标或手段被迫改变，
  不能只是"原来他是XX"然后剧情照旧。

⚠ 禁止：主角是天选之子 / 一切都是梦 / 死掉的人其实没死（除非前文已埋）/
突然冒出的失散亲人 / 幕后黑手是从没出现过的人。${hint ? `\n用户偏好（优先级最高）：${hint.trim()}` : ""}

只返回 JSON：
{ "items": [ { "twist": "...", "foreshadowNeeded": "..." } x3 ] }`;
    const user = `${commonHeader(ctx)}`;
    return {
      schema: TwistSchema,
      prompt: {
        system,
        user,
        responseFormatKind: "json_schema",
        jsonSchemaName: "InspireTwist",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["items"],
          properties: {
            items: {
              type: "array",
              minItems: 3,
              maxItems: 3,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["twist", "foreshadowNeeded"],
                properties: {
                  twist: { type: "string" },
                  foreshadowNeeded: { type: "string" },
                },
              },
            },
          },
        },
        temperature: 0.9,
        maxTokens: 1200,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// 7) stuck_suggestions — 4-6 条"我卡住了"建议
// ---------------------------------------------------------------------------

const StuckSchema = z.object({
  suggestions: z
    .array(
      z.object({
        kind: z.enum(["continue", "inspire_event", "polish", "outline", "rest"]),
        text: z.string().min(8).max(120),
        action: z
          .union([
            z.object({
              type: z.literal("run_task"),
              taskType: z.string(),
            }),
            z.object({
              type: z.literal("navigate"),
              href: z.string(),
            }),
          ])
          .optional(),
      }),
    )
    .min(4)
    .max(6),
});

export const stuckSuggestionsBuilder: InspireBuilder = {
  build(input): InspireBuilderResult {
    const { context: ctx, hint } = input;
    const system = `作者在写第${ctx.chapter.number}章《${ctx.chapter.title}》时卡住了。
请给 4-6 条"现在可以做什么"的建议。

可选 kind：
- continue：直接续写，action.type=run_task, taskType=continue_paragraph
- inspire_event：来个突发事件，action.type=run_task, taskType=inspire_event
- polish：先润色已写的，action.type=run_task, taskType=polish_full
- outline：去看大纲找方向，action.type=navigate, href="/outline"
- rest：暂时离开，action 留空

要求：
- 每条 kind 最多出现 1 次（避免重复）
- text 8-50 字，且必须**贴着这本书此刻的具体处境**说，不要给通用写作建议。
  反例（不要）："试着换个角度写写看"。正例："让燕未央此刻推门进来，逼他当场表态"。
- 建议要按"最省力的先来"排序：能马上动笔的排前面，需要回头改结构的排后面。
- 至少 3 条带 action${hint ? `\n用户附加上下文（优先级最高）：${hint.trim()}` : ""}

只返回 JSON：
{ "suggestions": [ { "kind": "...", "text": "...", "action"?: {...} } ] }`;
    const user = `${commonHeader(ctx)}${tailHint(ctx)}`;
    return {
      schema: StuckSchema,
      prompt: {
        system,
        user,
        responseFormatKind: "json_schema",
        jsonSchemaName: "StuckSuggestions",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["suggestions"],
          properties: {
            suggestions: {
              type: "array",
              minItems: 4,
              maxItems: 6,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["kind", "text"],
                properties: {
                  kind: {
                    type: "string",
                    enum: ["continue", "inspire_event", "polish", "outline", "rest"],
                  },
                  text: { type: "string" },
                  action: {
                    type: "object",
                    additionalProperties: false,
                    required: ["type"],
                    properties: {
                      type: { type: "string", enum: ["run_task", "navigate"] },
                      taskType: { type: "string" },
                      href: { type: "string" },
                    },
                  },
                },
              },
            },
          },
        },
        temperature: 0.7,
        maxTokens: 1000,
      },
    };
  },
};

export const INSPIRE_BUILDERS: Record<InspireTaskType, InspireBuilder> = {
  inspire_openings: inspireOpeningsBuilder,
  inspire_event: inspireEventBuilder,
  inspire_villain: inspireVillainBuilder,
  inspire_supporting: inspireSupportingBuilder,
  inspire_punchline: inspirePunchlineBuilder,
  inspire_twist: inspireTwistBuilder,
  stuck_suggestions: stuckSuggestionsBuilder,
};
