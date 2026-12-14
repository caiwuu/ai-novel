/**
 * §18.5 体检与一致性 5 个 prompt builder：
 *   - chapter_check       单章体检
 *   - consistency_character 单角色一致性
 *   - consistency_world_rule 单规则一致性
 *   - pacing_check        全书节奏
 *   - core_check          全书五字段保真
 */
import { z } from "zod";
import { ISSUE_CATEGORIES, ISSUE_LEVELS } from "@ai-novel/shared";
import type { PromptBuildResult, PromptBuilder } from "./types";

// ============================================================================
// 公共片段
// ============================================================================

// level / category 一律从 shared 取。
// 这里曾经各抄了一份，加 timeline_break 时只改了 shared，
// 模型给出的正确 category 被 zod 打回、重试时被迫改填 rule_break——
// 分类全错还看不出来。枚举只能有一个出处。

const PACING_LABELS = ["铺垫", "冲突", "爽点", "舒缓"] as const;

/**
 * 低于这个字数的章节不参与节奏 / 爽点 / 目标类判定。
 * 这些维度需要足够篇幅才谈得上，对 300 字的过场戏报"缺爽点"是必然成立的废话，
 * 而每章都来一条就把体检结果淹了。
 */
const SHORT_CHAPTER_CHARS = 800;
/** 单章体检直接读全文的上限，与 analyze-context 的 PLAINTEXT_MAX 一致 */
const CHECK_PROSE_MAX = 5000;

/**
 * 为什么每个 prompt 都要把 JSON 字段名原样写出来：
 * DeepSeek 目前对 `response_format: json_schema` 直接返回 400
 * （"This response_format type is unavailable now"），worker 会回退到纯文本，
 * 此时 jsonSchema 完全不起作用，字段名只能靠 prompt 约束。
 * 实测漏写字段名时模型会自造 pacing / lowValleys / pacingLabel 这类近义键，
 * 于是白白多跑一次反馈式重试。
 */
const CONSISTENCY_ISSUES_SHAPE = `仅返回 JSON，字段名必须与下面完全一致（一个字都不能改）：
{
  "issues": [
    {
      "level": "high" | "mid" | "low",
      "category": ${ISSUE_CATEGORIES.map((c) => `"${c}"`).join(" | ")},
      "title": "5-50 字，概括问题（必填，不能省）",
      "detail": "20-300 字具体证据（必填）",
      "fix": "10-200 字修改建议（可选）",
      "chapterRefs": ["方括号里的 chapterId 原文"]
    }
  ]
}
没有问题时返回 { "issues": [] }。`;

// ============================================================================
// chapter_check
// ============================================================================

export interface ChapterCheckCtx {
  workTitle: string;
  /** 题材 / 风格：节奏与爽点要按类型判断，慢热悬疑不能用爽文的密度去量 */
  workGenre?: string | null;
  workStyle?: string | null;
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
    digest: string | null; // §18.1：以 digest 为输入；缺失才回落 plainText
    plainText: string;     // 已截 5k
    /** 截断前的正文长度：放得下全文时直接读正文，digest 只给超长章用 */
    rawLength?: number;
  };
  characters: Array<{ name: string; roleType: string; flaw: string | null }>;
  worldRules: Array<{ title: string; summary: string | null }>;
  /**
   * 本章的场景切分。有多场时让模型顺带按场打分——
   * 全章一个平均冲突分对改稿毫无指导（"本章节奏偏慢"没法执行，
   * "第 2 场对峙拖沓"才能）。仍然只发一次请求，只是输出多几行。
   */
  scenes?: Array<{ index: number; title: string | null; excerpt: string }>;
}

export const ChapterCheckSchema = z.object({
  conflictScore: z.number().min(0).max(10),
  excitementCount: z.number().int().min(0).max(20),
  // dialogRatio 不再由 LLM 给：它是可以从正文精确算出来的量
  // （见 analyze-writer.computeDialogRatio），而且体检常以 digest 为输入，
  // digest 里没有对话原文，让模型估等于花钱买一个瞎猜的数。
  goalDelivered: z.enum(["yes", "partial", "no"]),
  pacingLabel: z.enum(PACING_LABELS),
  // 分场作品才有；单场章节不要求返回
  sceneScores: z
    .array(
      z.object({
        // 提示词要求 1-based，但模型时不时给 0-based。
        // 与其为此重试一次，不如收下再在写回时按最小值归一（见 analyze-writer）。
        index: z.number().int().min(0),
        conflictScore: z.number().min(0).max(10),
        excitementCount: z.number().int().min(0).max(20),
      }),
    )
    .max(12)
    .optional(),
  issues: z
    .array(
      z.object({
        level: z.enum(ISSUE_LEVELS),
        category: z.enum([
          "ooc",
          "rule_break",
          "pacing_low",
          "dialog_overflow",
          "excitement_lack",
          "goal_unclear",
        ]),
        title: z.string().min(5).max(50),
        detail: z.string().min(20).max(300),
        fix: z.string().min(10).max(200).optional(),
      }),
    )
    .max(8),
});
export type ChapterCheckParsed = z.infer<typeof ChapterCheckSchema>;

const chapterCheckJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "conflictScore",
    "excitementCount",
    "goalDelivered",
    "pacingLabel",
    "issues",
  ],
  properties: {
    conflictScore: { type: "number", minimum: 0, maximum: 10 },
    excitementCount: { type: "integer", minimum: 0, maximum: 20 },
    goalDelivered: { type: "string", enum: ["yes", "partial", "no"] },
    pacingLabel: { type: "string", enum: PACING_LABELS },
    sceneScores: {
      type: "array",
      maxItems: 12,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["index", "conflictScore", "excitementCount"],
        properties: {
          index: { type: "integer", minimum: 0 },
          conflictScore: { type: "number", minimum: 0, maximum: 10 },
          excitementCount: { type: "integer", minimum: 0, maximum: 20 },
        },
      },
    },
    issues: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["level", "category", "title", "detail"],
        properties: {
          level: { type: "string", enum: ISSUE_LEVELS },
          category: {
            type: "string",
            enum: [
              "ooc",
              "rule_break",
              "pacing_low",
              "dialog_overflow",
              "excitement_lack",
              "goal_unclear",
            ],
          },
          title: { type: "string", minLength: 5, maxLength: 50 },
          detail: { type: "string", minLength: 20, maxLength: 300 },
          fix: { type: "string", minLength: 10, maxLength: 200 },
        },
      },
    },
  },
};

export const chapterCheckBuilder: PromptBuilder<ChapterCheckCtx> = {
  build(ctx): PromptBuildResult {
    const five = formatCore(ctx.workCore);
    const chars =
      ctx.characters.length === 0
        ? "（无）"
        : ctx.characters
            .map(
              (c) =>
                `- ${c.name}（${c.roleType}${c.flaw ? "，缺陷：" + c.flaw : ""}）`,
            )
            .join("\n");
    const rules =
      ctx.worldRules.length === 0
        ? "（无）"
        : ctx.worldRules
            .map((r) => `- ${r.title}：${r.summary || ""}`)
            .join("\n");
    // 单章体检优先读正文：「冲击力被冲淡」「反应太平」这类判断只能看正文怎么写，
    // 拿摘要去判等于先把细节压扁再说它扁（曾出现「摘要中仅以一句带过」作为证据）。
    // 只有正文放不下（会被截断）时才退回 digest。
    const proseFits = (ctx.chapter.rawLength ?? ctx.chapter.plainText.length) <= CHECK_PROSE_MAX;
    const usingDigest = !!ctx.chapter.digest && !proseFits;
    const multiScene = (ctx.scenes?.length ?? 0) > 1;
    // 短章（草稿、过场、楔子）不参与节奏与爽点评判：
    // 800 字的篇幅本来就撑不起一个爽点，报出来只是噪音。
    const shortChapter = ctx.chapter.plainText.length < SHORT_CHAPTER_CHARS;
    const sceneBlock = multiScene
      ? `\n\n本章分为 ${ctx.scenes!.length} 场：\n` +
        ctx
          .scenes!.map(
            (s) =>
              `第 ${s.index} 场${s.title ? " · " + s.title : ""}：${s.excerpt}`,
          )
          .join("\n")
      : "";
    const text = usingDigest
      ? `本章 digest（结构化摘要，非正文原文）：\n${ctx.chapter.digest}`
      : proseFits
        ? `本章正文（全文）：\n${ctx.chapter.plainText}`
        : `本章正文（过长，已截取首尾）：\n${ctx.chapter.plainText}`;

    const system = `你是网文章节体检师。给定一章的概要 + 作品五字段 + 角色 / 规则清单，
请按以下结构返回 JSON：
{
  "conflictScore": 0-10,
  "excitementCount": 0-20（爽点/反转/解气出现次数）,
  "goalDelivered": "yes" | "partial" | "no",
  "pacingLabel": "铺垫" | "冲突" | "爽点" | "舒缓",
  "issues": [
    {
      "level": "high" | "mid" | "low",
      "category": "ooc" | "rule_break" | "pacing_low" | "dialog_overflow" | "excitement_lack" | "goal_unclear",
      "title": "10-30 字概括问题",
      "detail": "30-200 字具体证据，引用情节/对话/动作",
      "fix": "可选：30-150 字修改建议"
    }
  ]
}

【重要】每条 issue 必须同时包含 level + category + title + detail 四个字段，缺一不可。fix 是可选的。
【重要】issues 0-8 条；本章可以为 0。宁缺勿滥，不要凑数。
- level：high=改稿才能放心 / mid=建议优化 / low=微调
- category 含义：
  - ooc：角色行为脱离设定
  - rule_break：违反世界规则
  - pacing_low：节奏太慢
  - dialog_overflow：对话占比过高
  - excitement_lack：缺爽点
  - goal_unclear：本章目标未达成或不清晰

【评分口径】不要一律给中间值，分数要能区分好坏章节：
- conflictScore：本章有没有真正的对抗与赌注。无对抗 0-2；有摩擦但无风险 3-5；
  双方各有目标且互相挤压 6-8；生死/根本利益级 9-10。
- excitementCount：数"读者会想截图转发的时刻"（打脸、反转、解气、真相揭晓）。
  数不出来就是 0，不要为了好看凑数。
- goalDelivered：拿"本章目标"逐字对照本章实际发生的事。目标未设时按本章自身有无完成一件事判断。
- pacingLabel：按本章主导内容选，不要看它应该是什么，看它实际是什么。

【证据要求】每条 issue 的 detail 必须指出本章里的具体情节、对话或动作作为证据。
写不出具体证据的，就不要报这条。禁止"整体感觉略平淡"这类无法定位的评价。

【按题材判断节奏与爽点】作品题材：${ctx.workGenre || "未填"}；风格：${ctx.workStyle || "未填"}。
pacing_low / excitement_lack 要以这个题材的读者预期为准：悬疑、文学、慢热类作品靠氛围、悬念和信息递进推动，
"以氛围铺陈为主"本身不是问题——只有本章**既没有新信息、也没有关系或局势变化**时才报 pacing_low；
excitement_lack 只在本章本该兑现的期待（前文铺好的对峙、揭秘）被一笔带过时才报，不要拿"打脸 / 解气"去要求每一章。
人物反应克制、点到即止、把震动留给读者，这是文风不是缺陷——"她只是一怔，没有追问"不算冲击力不足。
excitement_lack 每章最多报 1 条，且只在作者明显跳过了本该展开的场面时才报。
detail 的证据必须来自正文，不许写"摘要里只有一句"。

【ooc 的定义】ooc 是角色**做了**与设定相反的事（设定从不说谎却当众撒谎）。
某个缺陷或特质"本章没出现 / 没被触发 / 没体现"不是 ooc，不要报——缺陷长期缺席由全书角色检查负责。
只被提及、没有实际行动的角色不做判断，也不要为此产出 issue。

【只评已写的】不要因为"缺少某某内容"而报问题，除非本章目标明确要求它。
不要评价与本章无关的全书结构问题（那是全书体检的事）。

【绝对不要报"本章目标未设定"】"本章目标"是作者自己填的备注字段，没填不是写作问题，
是他还没填而已。goalDelivered 判 no/partial 是可以的（那是评分），
但**不许**因此产出一条 goal_unclear 的 issue。
goal_unclear 只在一种情况下能报：正文本身读下来看不出这一章想干什么、
人物没有在追求任何东西——而且 detail 必须引正文的具体段落来证明，
不能写"未设定目标所以方向不明"。${
      shortChapter
        ? `

【本章篇幅只有 ${ctx.chapter.plainText.length} 字，属于短章或草稿】
篇幅不足以判断节奏与爽点**密度**：一段 300 字的过场戏本来就不该有爽点。
所以本章**不要**报 pacing_low / excitement_lack / dialog_overflow。
读得出的硬伤照报（ooc / rule_break），"整章看不出主角在追求什么"也照报。
没有就返回空数组。评分字段照常给，那是度量不是指责。`
        : ""
    }${
      multiScene
        ? `

【按场打分】本章分了多场（下方列出）。除了全章的 conflictScore / excitementCount，
再给每一场单独打一份，放进 sceneScores，index 与下方场号一一对应，一场都不要漏。
全章分应当与各场分大致自洽（不能各场都是 2 分而全章给 9 分）。
分场打分的意义在于可执行：「第 2 场对峙拖沓」能改，「本章节奏偏慢」不能。`
        : ""
    }${
      usingDigest
        ? `

【输入是 digest 不是原文】本次给你的是结构化摘要，没有原始句子：
- 不要报任何依赖字句层面的问题（用词重复、句式单调、语病），digest 里看不出这些。
- 只报结构层面的问题：目标、冲突、节奏、角色行为、规则冲突。`
        : ""
    }`;

    const user = `《${ctx.workTitle}》故事五字段：
${five}

主要角色：
${chars}

涉及规则：
${rules}

第${ctx.chapter.number}章 · ${ctx.chapter.title}
本章目标：${ctx.chapter.goal || "（未设）"}

${text}${sceneBlock}

仅返回 JSON。`;

    return {
      system,
      user,
      temperature: 0.2,
      maxTokens: 1500,
      responseFormatKind: "json_schema",
      jsonSchemaName: "ChapterCheck",
      jsonSchema: chapterCheckJsonSchema,
    };
  },
};

// ============================================================================
// consistency_character / consistency_world_rule
// 复用同一个 schema：issues[]
// ============================================================================

export const ConsistencyIssuesSchema = z.object({
  issues: z
    .array(
      z.object({
        level: z.enum(ISSUE_LEVELS),
        category: z.enum(ISSUE_CATEGORIES),
        title: z.string().min(5).max(50),
        detail: z.string().min(20).max(300),
        fix: z.string().min(10).max(200).optional(),
        chapterRefs: z.array(z.string()).max(20),
      }),
    )
    .max(10),
});
export type ConsistencyIssuesParsed = z.infer<typeof ConsistencyIssuesSchema>;

const consistencyIssuesJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["issues"],
  properties: {
    issues: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["level", "category", "title", "detail", "chapterRefs"],
        properties: {
          level: { type: "string", enum: ISSUE_LEVELS },
          category: { type: "string", enum: ISSUE_CATEGORIES },
          title: { type: "string", minLength: 5, maxLength: 50 },
          detail: { type: "string", minLength: 20, maxLength: 300 },
          fix: { type: "string", minLength: 10, maxLength: 200 },
          chapterRefs: { type: "array", items: { type: "string" }, maxItems: 20 },
        },
      },
    },
  },
};

// --- consistency_character ---

/**
 * 角色弧线追踪：在一致性检查的同一次调用里顺带给出，不额外花一次 LLM。
 * stage：0 未展开 / 1 起点（缺陷主导）/ 2 受挫（缺陷付出代价）/ 3 转变（开始做不同选择）/ 4 完成（弧线兑现）
 * 可选：模型漏掉就不更新，不让整个一致性结果因此作废。
 */
export const ARC_STAGE_LABELS = ["未展开", "起点", "受挫", "转变", "完成"] as const;

export const CharacterArcSchema = z.object({
  stage: z.number().int().min(0).max(4),
  progress: z.number().int().min(0).max(100),
  currentEmotion: z.string().min(1).max(12),
  recentChange: z.string().min(4).max(80),
});

export const CharacterConsistencySchema = ConsistencyIssuesSchema.extend({
  arc: CharacterArcSchema.optional(),
});
export type CharacterConsistencyParsed = z.infer<typeof CharacterConsistencySchema>;

const characterConsistencyJsonSchema = {
  ...consistencyIssuesJsonSchema,
  required: ["issues", "arc"],
  properties: {
    ...consistencyIssuesJsonSchema.properties,
    arc: {
      type: "object",
      additionalProperties: false,
      required: ["stage", "progress", "currentEmotion", "recentChange"],
      properties: {
        stage: { type: "integer", minimum: 0, maximum: 4 },
        progress: { type: "integer", minimum: 0, maximum: 100 },
        currentEmotion: { type: "string", minLength: 1, maxLength: 12 },
        recentChange: { type: "string", minLength: 4, maxLength: 80 },
      },
    },
  },
};


export interface ConsistencyCharacterCtx {
  workTitle: string;
  character: {
    name: string;
    roleType: string;
    desire: string | null;
    flaw: string | null;
    arc: string | null;
  };
  appearances: Array<{ chapterId: string; number: number; title: string; digest: string | null }>;
  /**
   * 全书最新章号。没有它，prompt 里"超过 6 章未出场"这条规则模型无从计算
   * （它只看得到出场记录，不知道书写到哪了）。
   */
  latestChapterNumber: number;
  /**
   * 该角色担任视角人物的场次。
   * 视角是硬约束：POV 角色只能知道他在场听到看到的、或别人告诉他的。
   * 没有这份清单，"这一场他知道了他不可能知道的事"这类硬伤查不出来。
   */
  povScenes?: Array<{
    chapterNumber: number;
    sceneIndex: number;
    title: string | null;
    location: string | null;
    excerpt: string;
  }>;
}

export const consistencyCharacterBuilder: PromptBuilder<ConsistencyCharacterCtx> = {
  build(ctx): PromptBuildResult {
    const apps = ctx.appearances.length
      ? ctx.appearances
          .map(
            (a) =>
              `[${a.chapterId}] 第${a.number}章 · ${a.title}\n  ${a.digest || "（无 digest）"}`,
          )
          .join("\n\n")
      : "（无出场记录）";

    const lastSeen = ctx.appearances.length
      ? ctx.appearances[ctx.appearances.length - 1].number
      : null;
    const absent = lastSeen == null ? null : ctx.latestChapterNumber - lastSeen;

    const system = `你是角色一致性检查师。给定一个角色的设定卡 + 该角色出场所有章节的 digest，
判断角色行为 / 语气 / 决策有没有偏离设定卡。

判定标准（只报能落到具体章节的问题）：
- 与 flaw 不符：本该被缺陷绊住的场合却表现得毫无障碍，且没有任何触发事件解释这个变化
- 与 arc 相反：决策方向与设定的成长曲线背道而驰，且书里没给转折理由
- 语气断裂：同一角色在不同章的说话方式判若两人
- 动机漂移：他追求的东西换了，但书里没交代为什么换

写 issue 时：
- 必须给 chapterRefs（用方括号里的 chapterId 原文），detail 里点名是哪一章的哪个行为
- 角色一致性问题 category 用 ooc；长期消失用 foreshadow_lost；视角越界用 pov_break
- 只依据 digest 里写明的内容判断。digest 缺失或过简的章节直接跳过，不要靠猜

⚠ 不算问题的情况（不要报）：
- 角色成长带来的合理变化，只要书里给了触发事件
- 同一性格在不同处境下的不同表现
- 设定卡字段为空时的任何"推测性"偏离

宁可少抓真问题，也不要凭风格猜测乱发。没发现确凿问题就返回空数组。issues 0-10 条。${
      ctx.povScenes?.length
        ? `

【视角越界（category=pov_break）】下方列出该角色担任**视角人物**的场次。
视角是硬约束：POV 角色只能知道三种事——他在场亲眼所见亲耳所闻的、他自己想的、别人明确告诉他的。
在这些场次里检查有没有：
- 他知道了同时发生在别处的事，而书里没交代他是怎么知道的
- 叙述钻进了别人的脑子（写出了另一个角色的内心活动）
- 他叫得出没人告诉过他的名字、说得出他没见过的细节
这类问题 level 至少 mid：读者会当场出戏，且改起来要动整段叙述。
非 POV 场次不受此限——那些场里他只是个被描写的对象。`
        : ""
    }

${CONSISTENCY_ISSUES_SHAPE}

【弧线追踪（字段 arc，必填）】同时给出该角色截至最新出场章的成长状态：
- stage：0 未展开（还没开始变化）/ 1 起点（缺陷仍主导选择）/ 2 受挫（缺陷让他付出了代价）/ 3 转变（开始做出与缺陷相反的选择）/ 4 完成（弧线兑现）
- progress：0-100，弧线整体完成度；没有设定成长弧线时按 desire / flaw 推断，从未出场给 0
- currentEmotion：他在最近一次出场结束时的情绪，2-6 个字（如「强压怒意」「如释重负」）
- recentChange：最近一次出场里他身上发生的、对弧线有意义的变化，一句话，写给作者看
只依据 digest，不要编造没写到的情节。`;

    const user = `作品：《${ctx.workTitle}》
角色卡：
- 姓名：${ctx.character.name}
- 角色类型：${ctx.character.roleType}
- 欲望：${ctx.character.desire || "（无）"}
- 缺陷：${ctx.character.flaw || "（无）"}
- 成长弧线：${ctx.character.arc || "（无）"}

全书进度：已写到第 ${ctx.latestChapterNumber} 章。
该角色最后一次出场：${lastSeen == null ? "从未出场" : `第 ${lastSeen} 章`}${
      absent != null && absent >= 6
        ? `，此后已连续 ${absent} 章未出现 —— 请补一条 level=mid / category=foreshadow_lost 的 issue 说明角色掉线`
        : "（未构成掉线，不要因此报 issue）"
    }

出场章节（按章序）：
${apps}${
      ctx.povScenes?.length
        ? `\n\n以该角色为视角的场次（共 ${ctx.povScenes.length} 场）：\n` +
          ctx.povScenes
            .map(
              (s) =>
                `第${s.chapterNumber}章 第${s.sceneIndex}场${s.title ? " · " + s.title : ""}${s.location ? "（" + s.location + "）" : ""}\n  ${s.excerpt}`,
            )
            .join("\n")
        : ""
    }

仅返回 JSON：{ "issues": [...], "arc": { "stage": 0, "progress": 0, "currentEmotion": "...", "recentChange": "..." } }`;

    return {
      system,
      user,
      temperature: 0.2,
      maxTokens: 1700,
      responseFormatKind: "json_schema",
      jsonSchemaName: "CharacterConsistency",
      jsonSchema: characterConsistencyJsonSchema,
    };
  },
};

// --- consistency_world_rule ---

export interface ConsistencyWorldRuleCtx {
  workTitle: string;
  rule: {
    title: string;
    category: string;
    summary: string | null;
    desc: string | null;
  };
  involvedChapters: Array<{ chapterId: string; number: number; title: string; digest: string | null }>;
}

export const consistencyWorldRuleBuilder: PromptBuilder<ConsistencyWorldRuleCtx> = {
  build(ctx): PromptBuildResult {
    const list = ctx.involvedChapters.length
      ? ctx.involvedChapters
          .map(
            (c) =>
              `[${c.chapterId}] 第${c.number}章 · ${c.title}\n  ${c.digest || "（无 digest）"}`,
          )
          .join("\n\n")
      : "（无相关章节）";

    const system = `你是世界规则一致性检查师。给定一条规则（title + summary + desc）+ 涉及该规则的章节 digest，
判断有没有章节明显违反规则，或者把规则改写得前后不一致。

算违反的三种情况：
1. 直接抵触——章节里发生的事被规则明令禁止，且书里没给例外说明
2. 代价蒸发——规则规定了代价，章节里用了却没付
3. 前后不一——同一条规则在不同章里的运作方式互相矛盾

写 issue 时：level=high（动摇设定根基）/ mid（局部矛盾），category=rule_break，
chapterRefs 用方括号里的 chapterId 原文，detail 里点明"规则怎么说 / 这一章怎么做"的对照。

⚠ 不算违反（不要报）：
- 规则在某章被作者补充或扩展，但与原规则不冲突
- 章节只是提到这条规则，没有真正运用它
- digest 信息不足以判断的（宁可漏报）
- 规则本身表述模糊留出的解释空间

issues 0-10 条；没发现确凿冲突就返回空数组。

${CONSISTENCY_ISSUES_SHAPE}`;

    const user = `作品：《${ctx.workTitle}》
规则：
- 名称：${ctx.rule.title}
- 类别：${ctx.rule.category}
- 摘要：${ctx.rule.summary || "（无）"}
- 详细：${ctx.rule.desc || "（无）"}

涉及章节：
${list}

仅返回 JSON：{ "issues": [...] }`;

    return {
      system,
      user,
      temperature: 0.2,
      maxTokens: 1500,
      responseFormatKind: "json_schema",
      jsonSchemaName: "ConsistencyIssues",
      jsonSchema: consistencyIssuesJsonSchema,
    };
  },
};

// ============================================================================
// pacing_check
// ============================================================================

export interface PacingCheckCtx {
  workTitle: string;
  workGenre?: string | null;
  workStyle?: string | null;
  chapters: Array<{
    number: number;
    title: string;
    digest: string | null;
    conflictScore: number | null;
    excitementCount: number | null;
  }>;
}

export const PacingCheckSchema = z.object({
  points: z
    .array(
      z.object({
        chapter: z.number().int(),
        label: z.enum(PACING_LABELS),
        score: z.number().min(0).max(100),
      }),
    )
    .max(200),
  lows: z
    .array(
      z.object({
        startChapter: z.number().int(),
        endChapter: z.number().int(),
        suggestion: z.string().min(15).max(200),
      }),
    )
    .max(10),
});
export type PacingCheckParsed = z.infer<typeof PacingCheckSchema>;

const pacingCheckJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["points", "lows"],
  properties: {
    points: {
      type: "array",
      maxItems: 200,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["chapter", "label", "score"],
        properties: {
          chapter: { type: "integer" },
          label: { type: "string", enum: PACING_LABELS },
          score: { type: "number", minimum: 0, maximum: 100 },
        },
      },
    },
    lows: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["startChapter", "endChapter", "suggestion"],
        properties: {
          startChapter: { type: "integer" },
          endChapter: { type: "integer" },
          suggestion: { type: "string", minLength: 15, maxLength: 200 },
        },
      },
    },
  },
};

export const pacingCheckBuilder: PromptBuilder<PacingCheckCtx> = {
  build(ctx): PromptBuildResult {
    const table = ctx.chapters
      .map(
        (c) =>
          `第${c.number}章 · ${c.title}` +
          (c.conflictScore != null ? ` [c=${c.conflictScore}]` : "") +
          (c.excitementCount != null ? ` [e=${c.excitementCount}]` : "") +
          `\n  ${c.digest || "（无 digest）"}`,
      )
      .join("\n");

    const system = `你是网文节奏分析师。给定一本书的章节摘要表（含若干已知冲突分 c 和爽点数 e），
任务：
1) 给每一章打 pacingLabel（铺垫/冲突/爽点/舒缓）+ score (0-100)，score 衡量"读者读完这章想不想接着读下一章"
2) 找出 score < 40 且连续 ≥ 3 章的低谷段，每段给 1 条 suggestion（怎么提）

打分口径（必须拉开差距）：
- 0-30：这一章没有推进任何事，读者会弃书
- 31-50：只有信息交代或过渡，没有对抗也没有回报
- 51-70：有推进有摩擦，但没有让人记住的时刻
- 71-85：有明确的冲突升级或情绪回报
- 86-100：反转、打脸、真相揭晓这类高光章
输入里已有的 c（冲突分）和 e（爽点数）是硬证据，打分不要与它们明显矛盾。

要求：
- points 必须覆盖输入表里的每一章，章号严格对应输入，不要漏章不要造章。
- 不要回避问题：连续多章没有推进，就是低谷，照实打低分。
- 按题材判断：作品题材是「${ctx.workGenre || "未填"}」，风格「${ctx.workStyle || "未填"}」。
  悬疑、文学、慢热类作品里，新线索、新疑点、关系的松动本身就是回报，不要拿"没有打脸 / 没有爽点"给它们打低分；
  只有既无新信息、又无局势或关系变化的章才算低谷。
- 禁止把所有章都打在 55-70 这个安全区间里；分布要有起伏。
- suggestion 要具体到「在第几章加什么」，不要写「建议加强节奏」这类空话。
- 低谷段判定严格按 score < 40 且连续 ≥ 3 章；不满足就返回空数组，不要凑。

仅返回 JSON，字段名必须与下面完全一致（不要用 pacing / lowValleys / pacingLabel 这类近义名）：
{
  "points": [
    { "chapter": 章号整数, "label": "铺垫" | "冲突" | "爽点" | "舒缓", "score": 0-100 }
  ],
  "lows": [
    { "startChapter": 整数, "endChapter": 整数, "suggestion": "15-200 字" }
  ]
}
两个键都必须出现，没有低谷时 "lows" 给 []。`;

    const user = `《${ctx.workTitle}》共 ${ctx.chapters.length} 章。

章节表：
${table}

仅返回 JSON。`;

    return {
      system,
      user,
      temperature: 0.3,
      maxTokens: 4000,
      responseFormatKind: "json_schema",
      jsonSchemaName: "PacingCheck",
      jsonSchema: pacingCheckJsonSchema,
    };
  },
};

// ============================================================================
// timeline_check —— 跨章时间 / 地点连续性
// ============================================================================

export interface TimelineCheckCtx {
  workTitle: string;
  /** 按阅读顺序排好的场景序列 */
  scenes: Array<{
    chapterId: string;
    chapterNumber: number;
    sceneIndex: number;
    title: string | null;
    location: string | null;
    storyTime: string | null;
    excerpt: string;
  }>;
}

export const timelineCheckBuilder: PromptBuilder<TimelineCheckCtx> = {
  build(ctx): PromptBuildResult {
    const list = ctx.scenes
      .map(
        (s) =>
          `[${s.chapterId}] 第${s.chapterNumber}章 第${s.sceneIndex}场` +
          `${s.title ? " · " + s.title : ""}` +
          `｜地点：${s.location || "未标"}｜时间：${s.storyTime || "未标"}\n  ${s.excerpt}`,
      )
      .join("\n");

    const system = `你是小说时间线校对师。给定全书按阅读顺序排列的场景序列（含各场标注的地点与故事时间），
找出**时间或空间上说不通**的地方。

要抓的三类，每一类都有严格门槛：

1. 时间倒错 —— 后一场的时间点明确早于前一场，且书里没有交代这是回忆或插叙。
   （"初八清晨"之后出现"初六黄昏"）

2. 时间矛盾 —— 两处对**同一个时刻**的陈述不可能同时成立。
   必须是回溯性的直接冲突：前一场写"昨夜大雨下了整宿"，后一场却说"昨夜星子密得像盐"。
   **不算矛盾**：天气、光线、人的状态随时间自然变化。傍晚没下雨、入夜下起雨，
   是天气变了，不是作者写错了。小说没有义务描写每一次转变。

3. 空间瞬移 —— 人物出现在一个**以给定的时间差根本赶不到**的地方。
   必须先算时间差：差了几个时辰或更久的，默认赶得到，不要报。
   只有"上一场刚在城南，下一句就在千里外"这种量级才算。
   中间没写赶路过程**不是**问题——省略旅途是常规叙事手法，不是漏洞。

判定纪律：
- 只依据场次里写明的信息判断。地点 / 时间标了"未标"的，**不要**因为"没标"就报问题，
  也不要靠猜它应该是什么。缺标注是作者还没填，不是剧情错误。
- 明写的回忆、梦境、插叙、多线并行不算倒错。
- 不要报"缺少过渡描写""没有交代如何到达""转换突兀"——那是节奏问题，不归你管。
  你只管**事实上不可能**，不管**写得够不够细**。
- 拿不准就不报。时间线误报比漏报更烦人：作者要花时间去确认一个不存在的问题，
  几次之后他就再也不看这一栏了。

每条 issue：level（high=读者一定会发现的硬伤 / mid=细心读者会疑惑 / low=瑕疵）、
category 固定 timeline_break、chapterRefs 用方括号里的 chapterId 原文（涉及几场就列几个）、
detail 要把冲突的两处一起引出来（"第 3 章第 2 场说…，第 5 章第 1 场却说…"）。

issues 0-10 条，没发现就返回空数组。

${CONSISTENCY_ISSUES_SHAPE}`;

    const user = `作品：《${ctx.workTitle}》，共 ${ctx.scenes.length} 场。

场景序列（阅读顺序）：
${list}

仅返回 JSON。`;

    return {
      system,
      user,
      temperature: 0.2,
      maxTokens: 2000,
      responseFormatKind: "json_schema",
      jsonSchemaName: "ConsistencyIssues",
      jsonSchema: consistencyIssuesJsonSchema,
    };
  },
};

// ============================================================================
// core_check
// ============================================================================

export interface CoreCheckCtx {
  workTitle: string;
  workCore: {
    desire: string | null;
    obstacle: string | null;
    flaw: string | null;
    conflict: string | null;
    cost: string | null;
  };
  chapters: Array<{ chapterId: string; number: number; title: string; digest: string | null }>;
  heroName: string | null;
}

export const CoreCheckSchema = z.object({
  score: z.number().min(0).max(100),
  drifted: z
    .array(
      z.object({
        field: z.enum(["desire", "obstacle", "flaw", "conflict", "cost"]),
        severity: z.enum(ISSUE_LEVELS),
        why: z.string().min(20).max(300),
        chapterRefs: z.array(z.string()).max(20),
      }),
    )
    .max(5),
});
export type CoreCheckParsed = z.infer<typeof CoreCheckSchema>;

const coreCheckJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["score", "drifted"],
  properties: {
    score: { type: "number", minimum: 0, maximum: 100 },
    drifted: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["field", "severity", "why", "chapterRefs"],
        properties: {
          field: {
            type: "string",
            enum: ["desire", "obstacle", "flaw", "conflict", "cost"],
          },
          severity: { type: "string", enum: ISSUE_LEVELS },
          why: { type: "string", minLength: 20, maxLength: 300 },
          chapterRefs: { type: "array", items: { type: "string" }, maxItems: 20 },
        },
      },
    },
  },
};

export const coreCheckBuilder: PromptBuilder<CoreCheckCtx> = {
  build(ctx): PromptBuildResult {
    const five = formatCore(ctx.workCore);
    const list = ctx.chapters
      .map(
        (c) => `[${c.chapterId}] 第${c.number}章 · ${c.title}\n  ${c.digest || "（无 digest）"}`,
      )
      .join("\n\n");

    const system = `你是作品内核体检师。给定故事五字段 + 全书章节 digest 列表，
逐个字段判断它是在全书中被一致地贯彻，还是已经"漂移"。

漂移的定义：字段所描述的东西在后续章节里换了，而书里没有给出让它改变的事件。
- 例：欲望从"找回身世"在第 10 章后变成"称霸江湖"，中间没有任何转折交代 → drift（field=desire, severity=mid）
- 例：缺陷"自卑"在前 5 章鲜明，第 6 章后角色突然自信，没有触发事件 → drift（field=flaw）
- 例：设定的失败代价从未在任何一章被真正威胁到，主角一路无风险 → drift（field=cost）

不算漂移（不要报）：
- 有明确事件推动的合理演变（这正是好故事该有的）
- 某几章没提到这个字段——字段不必每章出现，只在与它相关时才评判
- 字段本身为空或写得笼统，无从判断

score (0-100) 打分口径：
- 90-100：五个字段全程贯彻，每章都能感到主轴在推进
- 70-89：主轴清楚，个别字段偶尔失焦
- 50-69：有 1-2 个字段明显漂移，或长期被搁置
- 30-49：主轴松动，读者已经说不清主角在追求什么
- 0-29：跑偏，当前故事与设定的内核基本无关
不要默认给 80 分；没有发现问题时也要说明依据（drifted 为空 + 高分）。

drifted 0-5 条，按 severity 从高到低排序，每条的 why 要点名具体章节作为证据，
chapterRefs 用方括号里的 chapterId 原文。

仅返回 JSON，字段名必须与下面完全一致：
{
  "score": 0-100 的数值,
  "drifted": [
    {
      "field": "desire" | "obstacle" | "flaw" | "conflict" | "cost",
      "severity": "high" | "mid" | "low",
      "why": "20-300 字，点名具体章节",
      "chapterRefs": ["方括号里的 chapterId 原文"]
    }
  ]
}
两个键都必须出现，没有漂移时 "drifted" 给 []。`;

    const user = `作品：《${ctx.workTitle}》${ctx.heroName ? "（主角：" + ctx.heroName + "）" : ""}
故事五字段：
${five}

全书章节摘要：
${list}

仅返回 JSON。`;

    return {
      system,
      user,
      temperature: 0.2,
      maxTokens: 1500,
      responseFormatKind: "json_schema",
      jsonSchemaName: "CoreCheck",
      jsonSchema: coreCheckJsonSchema,
    };
  },
};

// ============================================================================
// helpers
// ============================================================================

function formatCore(c: ChapterCheckCtx["workCore"]): string {
  return [
    `- 主角欲望：${c.desire || "（未提供）"}`,
    `- 外部阻碍：${c.obstacle || "（未提供）"}`,
    `- 内心缺陷：${c.flaw || "（未提供）"}`,
    `- 核心冲突：${c.conflict || "（未提供）"}`,
    `- 失败代价：${c.cost || "（未提供）"}`,
  ].join("\n");
}

// ============================================================================
// Registry — 单 type 的（chapter_check 是单 type 调度；其余 4 个由 worker 内部
// 自己 import builder 直接用，不进 registry）
// ============================================================================

export const ANALYZE_BUILDERS = {
  chapter_check: chapterCheckBuilder,
} as const;

export const ANALYZE_SCHEMAS = {
  chapter_check: { zod: ChapterCheckSchema, name: "ChapterCheck" },
} as const;

export type AnalyzeTaskType = keyof typeof ANALYZE_BUILDERS;
