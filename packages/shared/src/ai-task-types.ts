/**
 * 30 种 AITaskType — 与 §14 全表对齐。
 * 6 个 category 用于历史筛选 / 配额聚合（§13.1）。
 */
export const AI_TASK_TYPES = [
  // paragraph_gen (6)
  "continue_paragraph",
  "continue_dialog",
  "continue_action",
  "continue_psych",
  "continue_to_end",
  "continue_variants",
  // paragraph_rewrite (6)
  "enhance_conflict",
  "add_excitement",
  "tune_pacing",
  "restyle",
  "plant_foreshadow",
  "bubble_rewrite",
  // polish (6)
  "polish_full",
  "polish_visual",
  "polish_compress",
  "polish_emotion",
  "polish_ooc",
  "polish_style",
  // inspire (7, 含 stuck_suggestions)
  "inspire_openings",
  "inspire_event",
  "inspire_villain",
  "inspire_supporting",
  "inspire_punchline",
  "inspire_twist",
  "stuck_suggestions",
  // chapter_analysis (4)
  "chapter_check",
  "chapter_summary",
  "chapter_digest",
  "extract_hooks",
  "suggest_scenes",
  // work_analysis (7)
  "core_check",
  "timeline_check",
  "consistency_full",
  "consistency_character",
  "consistency_world_rule",
  "consistency_foreshadow",
  "pacing_check",
  "analyze_full",
  "impact_analysis",
  // onboarding (5)
  "onboard_titles",
  "onboard_chapter1_outline",
  "onboard_world_seed",
  "onboard_character_seed",
  "onboard_three_act",
  // onboarding 编排父任务（不调 LLM，只串 children）
  "onboard_seed_all",
  // tools (M7.3) — 工作台 4 卡，无作品上下文 / 跨作品独立工具
  "tool_inspire_seeds",
  "tool_outline_gen",
  "tool_world_batch",
  "tool_character_batch",
  "tool_core_suggest",
] as const;

export type AITaskType = (typeof AI_TASK_TYPES)[number];

export const AI_TASK_CATEGORIES = {
  paragraph_gen: [
    "continue_paragraph",
    "continue_dialog",
    "continue_action",
    "continue_psych",
    "continue_to_end",
    "continue_variants",
  ],
  paragraph_rewrite: [
    "enhance_conflict",
    "add_excitement",
    "tune_pacing",
    "restyle",
    "plant_foreshadow",
    "bubble_rewrite",
  ],
  polish: [
    "polish_full",
    "polish_visual",
    "polish_compress",
    "polish_emotion",
    "polish_ooc",
    "polish_style",
  ],
  inspire: [
    "inspire_openings",
    "inspire_event",
    "inspire_villain",
    "inspire_supporting",
    "inspire_punchline",
    "inspire_twist",
    "stuck_suggestions",
  ],
  chapter_analysis: [
    "chapter_check",
    "chapter_summary",
    "chapter_digest",
    "extract_hooks",
    "suggest_scenes",
  ],
  work_analysis: [
    "core_check",
    "timeline_check",
    "consistency_full",
    "consistency_character",
    "consistency_world_rule",
    "consistency_foreshadow",
    "pacing_check",
    "analyze_full",
    "impact_analysis",
  ],
  onboarding: [
    "onboard_titles",
    "onboard_chapter1_outline",
    "onboard_world_seed",
    "onboard_character_seed",
    "onboard_three_act",
    "onboard_seed_all",
  ],
  tools: [
    "tool_inspire_seeds",
    "tool_outline_gen",
    "tool_world_batch",
    "tool_character_batch",
    "tool_core_suggest",
  ],
} as const satisfies Record<string, readonly AITaskType[]>;

export type AITaskCategory = keyof typeof AI_TASK_CATEGORIES;

export function categoryOf(type: AITaskType): AITaskCategory {
  for (const [cat, types] of Object.entries(AI_TASK_CATEGORIES)) {
    if ((types as readonly AITaskType[]).includes(type))
      return cat as AITaskCategory;
  }
  throw new Error(`unknown AITaskType: ${type}`);
}

// ----------------------------------------------------------------------------
// Onboarding 5 个 generate type 的 Output 类型（§16.6）
// ----------------------------------------------------------------------------
// 注意：CharacterRoleType / WorldCategory 复用 api-types.ts 已有定义，
// 与 schema.prisma + 前端 lib/format.ts 的现有枚举保持一致。

import type { CharacterRoleType, WorldCategory } from "./api-types";

export interface WorldEntryDraft {
  title: string;
  category: WorldCategory;
  summary: string;
  desc: string;
}

export interface CharacterDraft {
  name: string;
  roleType: CharacterRoleType;
  intro: string;
  motivation: string;
  appearance: string;
  tags: string[];
}

export interface OnboardTitlesOutput {
  titles: string[];
}
export interface OnboardWorldSeedOutput {
  rules: WorldEntryDraft[];
}
export interface OnboardCharacterSeedOutput {
  characters: CharacterDraft[];
}
export interface OnboardThreeActOutput {
  act1: string;
  act2: string;
  act3: string;
}
export interface OnboardChapter1OutlineOutput {
  summary: string;
}

export type OnboardingOutput =
  | OnboardTitlesOutput
  | OnboardWorldSeedOutput
  | OnboardCharacterSeedOutput
  | OnboardThreeActOutput
  | OnboardChapter1OutlineOutput;

// 父任务 onboard_seed_all 的 output（编排结果，不是 LLM 输出）
export interface OnboardSeedAllOutput {
  childTaskIds: {
    titles: string;
    worldSeed: string;
    characterSeed: string;
    threeAct: string;
    chapter1Outline: string;
  };
}

// ----------------------------------------------------------------------------
// M7.3 工具集 4 种 Tool 输入 / 输出
// ----------------------------------------------------------------------------

/** 灵感生成器输入：题材 + 调性 + 关键词，无作品上下文 */
export interface ToolInspireSeedsInput {
  /** 例如 "玄幻 / 都市 / 科幻 / 武侠 / 言情" */
  genre?: string;
  /** 例如 "热血 / 治愈 / 黑暗 / 悬疑 / 幽默" */
  tone?: string;
  /** 关键词数组，将作为种子注入 */
  keywords?: string[];
  /** 想要的 logline 数量，默认 5，最大 8 */
  count?: number;
}

export interface InspireSeedItem {
  /** 一句话 logline */
  logline: string;
  /** 主角钩子（一两句） */
  hero: string;
  /** 核心冲突 */
  conflict: string;
  /** 风格标签 */
  tags: string[];
}

export interface ToolInspireSeedsOutput {
  items: InspireSeedItem[];
}

// -----------------------------------------------------------------------------

/** 大纲生成器输入：必须基于已有作品（拉作品五字段当 seed） */
export interface ToolOutlineGenInput {
  workId: string;
  /** 卷数，默认 1，最大 3 */
  volumeCount?: number;
  /** 每卷章节数，默认 10，最大 30（合计上限 90 章） */
  chaptersPerVolume?: number;
  /** 用户额外指引（可选，例如 "走双线叙事 / 第二卷转入山门"） */
  hint?: string;
}

export interface OutlineChapterDraft {
  number: number;
  title: string;
  /** 一句话 logline */
  logline: string;
  /** 章节核心冲突 */
  conflict: string;
}

export interface OutlineVolumeDraft {
  number: number;
  title: string;
  /** 卷整体定位 */
  positioning: string;
  chapters: OutlineChapterDraft[];
}

export interface ToolOutlineGenOutput {
  volumes: OutlineVolumeDraft[];
}

// -----------------------------------------------------------------------------

/** 设定批量生成器：可绑定作品也可不绑（不绑则只能存为 WorldTemplate） */
export interface ToolWorldBatchInput {
  /** 绑定作品：传了就读取该作品的已有设定 / 角色，生成结果与之兼容且不重复 */
  workId?: string;
  /** 题材，如 "东方玄幻" */
  genre?: string;
  /** 主题，如 "修真分九品 / 灵气稀薄" */
  theme?: string;
  /** 期望条数，默认 8，最大 12 */
  count?: number;
  /** 期望覆盖的 category 子集；不传则均衡分布 */
  categories?: WorldCategory[];
}

export interface ToolWorldBatchOutput {
  rules: WorldEntryDraft[];
  /** 绑定作品时，与书里已有设定同名而被跳过的条目标题 */
  skippedDuplicates?: string[];
}

// -----------------------------------------------------------------------------

/** 角色批量生成器 */
export interface ToolCharacterBatchInput {
  /** 绑定作品：传了就读取该作品的已有角色 / 设定，新角色接进已有关系网且不撞名 */
  workId?: string;
  genre?: string;
  /** 自由提示，如 "民国背景，主角带异能" */
  hint?: string;
  /** 角色坐标分布；不传则系统给一组默认 hero×1 / villain×1 / ally×2 */
  composition?: Array<{
    roleType: CharacterRoleType;
    count: number;
  }>;
}

export interface ToolCharacterBatchOutput {
  characters: CharacterDraft[];
  /** 绑定作品时，与书里已有角色同名而被跳过的名字 */
  skippedDuplicates?: string[];
}

// -----------------------------------------------------------------------------

/**
 * 创建引导第 2 步「AI 帮我填」：一句话故事 → 故事五字段 + 题材 / 风格 / 标签建议。
 * 之前新作者得对着空白框自己写「内心缺陷」「失败代价」这类抽象概念，是引导里最劝退的一步。
 */
export interface ToolCoreSuggestInput {
  oneLiner: string;
}

export interface ToolCoreSuggestOutput {
  desire: string;
  obstacle: string;
  flaw: string;
  conflict: string;
  cost: string;
  /** 题材代码（xuanhuan / mystery …，与创建引导的选项一致） */
  genre: string;
  /** 风格代码（classic / literary …） */
  style: string;
  /** 2-4 个贴合本故事的短标签 */
  tags: string[];
}

export type ToolKind =
  | "inspire_seeds"
  | "outline_gen"
  | "world_batch"
  | "character_batch"
  | "core_suggest";

export type ToolOutput =
  | ToolInspireSeedsOutput
  | ToolOutlineGenOutput
  | ToolWorldBatchOutput
  | ToolCharacterBatchOutput
  | ToolCoreSuggestOutput;

/** 通用 tool 调用响应（API `POST /tools/<kind>`） */
export interface ToolRunResponse<T = ToolOutput> {
  taskId: string;
  output: T;
  /** 计费用：实际花费 */
  costMicroUsd: number;
  promptTokens: number;
  completionTokens: number;
  modelUsed: string;
}

// ----------------------------------------------------------------------------
// SSE 事件协议（§16.7.4）
// ----------------------------------------------------------------------------

export interface AIErrorPayload {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export type SSEEvent =
  | {
      type: "task_started";
      taskId: string;
      taskType: AITaskType;
    }
  | {
      // M3：流式 token（D19）。客户端把 delta 拼到当前段尾。
      type: "task_progress";
      taskId: string;
      delta: string;
      accumulated: number;
    }
  | {
      type: "task_succeeded";
      taskId: string;
      taskType: AITaskType;
      output: unknown;
    }
  | {
      type: "task_failed";
      taskId: string;
      taskType: AITaskType;
      error: AIErrorPayload;
    }
  | {
      type: "task_cancelled";
      taskId: string;
    }
  | {
      type: "parent_progress";
      parentTaskId: string;
      completedChildren: number;
      totalChildren: number;
    };

export interface SSEEnvelope {
  /** Redis 自增序号，作为 SSE `id:` 用于 Last-Event-ID 续传 */
  seq: number;
  event: SSEEvent;
}

// ----------------------------------------------------------------------------
// Onboarding generate 接口契约（§16.8）
// ----------------------------------------------------------------------------

export interface OnboardingGenerateResponse {
  parentTaskId: string;
  childTaskIds: {
    titles: string;
    worldSeed: string;
    characterSeed: string;
    threeAct: string;
    chapter1Outline: string;
  };
}

// ----------------------------------------------------------------------------
// M3 Chapter digest / summary 输出（§17.2.2）
// ----------------------------------------------------------------------------

export interface ChapterSummaryOutput {
  summary: string; // ≤100 字
}

export interface ChapterDigestOutput {
  digest: string; // ≤500 字结构化叙述
  scenes: string[]; // 场景一句话清单
  beats: Array<{
    type: "plant" | "resolve" | "climax" | "turn";
    desc: string;
  }>;
}

export interface ContinueOutput {
  text: string; // 完整续写文本
}

// ----------------------------------------------------------------------------
// M3 ContextBuilder 输出（前后端共用形状，写作页 / RightPanel 都要看）
// ----------------------------------------------------------------------------

export interface WriteContextDTO {
  /**
   * 本作品对话用哪种引号：corner=「」/ curly=“”。
   * 由正文实际用法统计得出，续写 / 改写 / 润色都跟随它，
   * 否则用「」的作者每生成一段就多一处混排，发布前得全文替换。
   */
  quoteStyle?: "corner" | "curly";
  chapter: {
    id: string;
    number: number;
    title: string;
    goal: string | null;
    wordCount: number;
    cursorPrefix: string; // 已截到 800 字
  };
  /**
   * 当前卷 = 主线定位。
   * 没有它，AI 只知道"这是第 12 章"，不知道这一卷要完成什么戏剧任务，
   * 写出来的段落容易脱离三幕结构自说自话。description 存的是 onboarding 生成的幕文。
   */
  volume?: {
    id: string;
    title: string;
    description: string | null; // 本卷三幕文本（已截 400 字）
    order: number;
    /** 本章是卷内第几章 / 卷内共几章 —— 让 AI 知道现在处于本卷的什么位置 */
    chapterIndex: number;
    chapterCount: number;
    targetChapters: number | null;
  };
  /**
   * 在场角色之间的人物关系（含暗线）。
   * 写小说时"谁欠谁的、谁瞒着谁"直接决定对白怎么写，此前完全没有进过 prompt。
   * visible=false 表示暗线：读者尚不知情，AI 可以据此写潜台词，但不能挑明。
   */
  relations?: Array<{
    id: string;
    fromName: string;
    toName: string;
    type: string;
    visible: boolean;
    note: string | null;
  }>;
  /** 上一章 digest（≤400 字）：承接场景、地点、人物情绪状态，比 60 字的 summary 信息量大得多 */
  prevChapterDigest?: {
    number: number;
    title: string;
    digest: string;
  } | null;
  /**
   * 光标所在的这一场戏。
   *
   * 比 cursorPrefix（机械地往前截 800 字）准得多：AI 拿到的是一个完整的叙事单元，
   * 知道这场戏在哪儿、谁在、要达成什么，而不是半截上下文。
   * 章里没有场景分隔时整章算一场，字段照常有值。
   */
  currentScene?: {
    id: string;
    /** 本章第几场 / 共几场，1 开始 */
    index: number;
    total: number;
    title: string | null;
    povName: string | null;
    location: string | null;
    storyTime: string | null;
    goal: string | null;
    /** 本场正文（已截 1500 字） */
    text: string;
  } | null;
  /** 上一场的收尾（末 200 字）：换场时要接得住，不换场时也是最近的上文 */
  prevSceneTail?: string | null;
  /**
   * 场景轨迹：最近几章（含本章）各自的场景列表，来自 chapter_digest 落库的 scenes。
   * 用途一是地点连续性（故事现在物理上在哪儿），二是避免本章重复已经演过的场景。
   * 数组按章序升序，最后一项通常就是"当前所在"。
   */
  recentScenes?: Array<{
    number: number;
    title: string;
    scenes: string[];
    /** true = 就是当前正在写的这一章 */
    isCurrent: boolean;
  }>;
  /**
   * 本章已发生的关键节拍（chapter_digest 的 beats）。
   * 续写时据此判断"高潮是不是已经过了""这个伏笔本章是不是已经埋过"。
   */
  chapterBeats?: Array<{ type: string; desc: string }>;
  core: {
    desire: string | null;
    obstacle: string | null;
    flaw: string | null;
    conflict: string | null;
    cost: string | null;
  };
  workMeta: {
    genre: string | null;
    style: string | null;
    tags: string[];
  };
  prevSummaries: Array<{
    chapterId: string;
    number: number;
    title: string;
    summary: string | null;
    /** true = 该章正文改过而摘要未重新生成（展示端提示"已过期"） */
    stale?: boolean;
  }>;
  characters: Array<{
    id: string;
    name: string;
    roleType: string;
    intro: string | null;
    desire: string | null;
    flaw: string | null;
  }>;
  /**
   * M3 补全：characters 是否为兜底数据（本章正文未识别到任何出场角色，
   * 返回的是 hero/heroine/villain 主要角色）。展示端据此改标题措辞。
   */
  charactersFallback?: boolean;
  worldRules: Array<{
    id: string;
    title: string;
    category: string;
    summary: string | null;
    /** 禁忌条目：右栏用红框标出的红线，AI 续写时必须知道它不能被违反 */
    forbidden?: boolean;
    /** 结构化条款（cap 3）：比 summary 更硬的可判定约束 */
    rules?: string[];
  }>;
  /**
   * 同 charactersFallback：本章未识别到任何涉及的规则，返回的是全书置顶规则。
   * 展示端不能把它说成"本章相关"。
   */
  worldRulesFallback?: boolean;
  openForeshadows: Array<{
    id: string;
    title: string;
    plantedAt: string | null;
    importance: number;
    /**
     * 伏笔实质内容（已截 100 字）。
     * 此前只传 title，模型看到「母亲的玉佩」却不知道埋的是什么、准备怎么爆，
     * 「顺势埋线 / 不要冲突」这类指令等于让它对着标题猜。
     */
    description?: string | null;
  }>;
  /**
   * M7.4c：素材库注入（风格参考）。
   * 取当前作品 + 全局素材，pinned 优先，cap 3，content 截 200 字。
   * 可选字段——老接口消费方无感知。
   */
  materials?: Array<{
    id: string;
    kind: string; // scene | prop | dialog
    title: string;
    content: string;
  }>;
}

/** A.2.2 continue_variants 输出：3 个不同走向的续写候选 */
export interface ContinueVariantsOutput {
  variants: Array<{
    /** 走向概括（≤15 字，如"父亲摊牌"） */
    direction: string;
    /** 续写正文（120-220 字） */
    text: string;
  }>;
}

/** A.1.3 extract_hooks 输出：本章候选伏笔（用户勾选后入伏笔库） */
export interface ExtractHooksOutput {
  hooks: Array<{
    title: string;
    description: string;
    /** 1-3，越高越关键 */
    importance: number;
  }>;
}

// 编辑器内统一的段落级任务请求体
// M2.5 扩到 24 个 type（continue_* 5 + rewrite 6 + polish 6 + inspire 7）
export type EditorAITaskType =
  // continue_*（流式 insert）
  | "continue_paragraph"
  | "continue_dialog"
  | "continue_action"
  | "continue_psych"
  | "continue_to_end"
  // A.2.2 多版本续写（非流式，一次出 3 个走向候选）
  | "continue_variants"
  // paragraph_rewrite（流式 replace 选区/段落）
  | "enhance_conflict"
  | "add_excitement"
  | "tune_pacing"
  | "restyle"
  | "plant_foreshadow"
  | "bubble_rewrite"
  // polish（流式 replace 选区/全章）
  | "polish_full"
  | "polish_visual"
  | "polish_compress"
  | "polish_emotion"
  | "polish_ooc"
  | "polish_style"
  // inspire（非流式 JSON 候选）
  | "inspire_openings"
  | "inspire_event"
  | "inspire_villain"
  | "inspire_supporting"
  | "inspire_punchline"
  | "inspire_twist"
  | "stuck_suggestions";

export interface CreateEditorAITaskInput {
  type: EditorAITaskType;
  chapterId: string;
  /** continue_* 用：plainText 光标偏移；缺省=末尾 */
  cursorOffset?: number;
  /** rewrite/polish 用：选区起止 plainText 偏移（缺省 = 当前段落 / 全章） */
  selection?: { from: number; to: number };
  /** 续写/续到章末长度 */
  length?: "short" | "normal" | "long"; // 80/200/400 字
  /** 用户自由 hint（bubble_rewrite 必填，其它可选） */
  hint?: string;
}

export interface CreateEditorAITaskResponse {
  taskId: string;
}

// ----------------------------------------------------------------------------
// M2.5 §19 paragraph_rewrite / polish 输出（流式，最终汇总成 text）
// ----------------------------------------------------------------------------

export interface RewriteOutput {
  text: string;       // 替换后的完整文本
  origLength: number; // 替换前选区字数
  newLength: number;  // 替换后字数
  /**
   * 仅 plant_foreshadow：改写时埋进去的那条伏笔，已自动落进伏笔库。
   * 此前这个任务只改正文、不建伏笔行，作者以为埋了，系统完全不知道，
   * 伏笔丢失检测自然也管不到它。
   */
  plantedForeshadow?: {
    id: string;
    title: string;
    description: string;
    importance: number;
  };
}

export type PolishOutput = RewriteOutput;

// ----------------------------------------------------------------------------
// M2.5 §19 inspire 输出（非流式 JSON 候选）
// ----------------------------------------------------------------------------

export interface InspireOpeningItem {
  title: string;        // 10-15 字章节名 / 段落主题
  opening: string;      // 80-150 字开场段落
  hook: string;         // 一句话钩子
}
export interface InspireOpeningsOutput {
  items: InspireOpeningItem[]; // 5 条
}

export interface InspireEventItem {
  event: string;        // 一句话事件描述
  why: string;          // 为什么此刻发生
  impact: string;       // 对当前剧情的搅动
}
export interface InspireEventOutput {
  items: InspireEventItem[]; // 5 条
}

export interface InspireVillainItem {
  name: string;
  motive: string;       // 动机
  weapon: string;       // 杀手锏 / 手段
  twist: string;        // 反转 / 与主角的隐藏关联
}
export interface InspireVillainOutput {
  items: InspireVillainItem[]; // 3 条
}

export interface InspireSupportingItem {
  name: string;
  role: string;         // 工具人 / 镜像角色 / 喜剧担当 等
  hook: string;         // 进入剧情的钩子
}
export interface InspireSupportingOutput {
  items: InspireSupportingItem[]; // 5 条
}

export interface InspirePunchlineItem {
  line: string;         // 金句本体
  scene: string;        // 适合的场景
}
export interface InspirePunchlineOutput {
  items: InspirePunchlineItem[]; // 5 条
}

export interface InspireTwistItem {
  twist: string;
  foreshadowNeeded: string; // 需要在哪里埋伏笔
}
export interface InspireTwistOutput {
  items: InspireTwistItem[]; // 3 条
}

export interface StuckSuggestionItem {
  kind:
    | "continue"        // 直接续写
    | "inspire_event"   // 来个突发事件
    | "polish"          // 先润色再继续
    | "outline"         // 看大纲找方向
    | "rest";           // 离开一下
  text: string;         // 一句话建议
  /** 可点击执行的动作；前端解析 type → 调对应 task */
  action?:
    | { type: "run_task"; taskType: EditorAITaskType }
    | { type: "navigate"; href: string };
}
export interface StuckSuggestionsOutput {
  suggestions: StuckSuggestionItem[]; // 4-6 条
}

export type InspireOutput =
  | InspireOpeningsOutput
  | InspireEventOutput
  | InspireVillainOutput
  | InspireSupportingOutput
  | InspirePunchlineOutput
  | InspireTwistOutput
  | StuckSuggestionsOutput;
