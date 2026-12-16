/**
 * 前后端共用的 DTO / 资源公约。
 * 这里只放"形状"，不依赖 Prisma 类型，前端可直接 import。
 */

// ----- 封面色板与图标（§D11） -----
export const COVER_COLORS = [
  "#8b87c7", // 雾紫
  "#c89a8a", // 雾陶
  "#7d8fb0", // 暮蓝
  "#8eb3a1", // 雾绿
  "#88a8be", // 雾青
  "#c79bb1", // 雾粉
  "#bba37a", // 土黄
  "#a8acb6", // 中灰
] as const;

export type CoverColor = (typeof COVER_COLORS)[number];

export const COVER_ICONS = [
  "mountain",
  "volcano",
  "pagoda",
  "field",
  "wave",
  "frame",
  "sword",
  "draft",
] as const;

export type CoverIcon = (typeof COVER_ICONS)[number];

// ----- 章节状态 / 标记 -----
export type ChapterStatus = "planned" | "draft" | "writing" | "done";
export type ChapterFlag = "warn" | "fire";

// 前端左栏列表用的扁平摘要（与现有 mock 对齐 + 新增 number/version）。
export interface ChapterSummary {
  id: string;
  workId: string;
  volumeId: string;
  number: number;
  order: number;
  title: string;
  status: ChapterStatus;
  flags: ChapterFlag[];
  wordCount: number;
  goal?: string | null;
  summary?: string | null;
  /** C7.3 章卡量化指标（chapter_check 体检产物；未体检时为 null） */
  conflictScore?: number | null;
  /** 爽点出现"次数"（0-20），不是 0-10 的强度 */
  excitementCount?: number | null;
  /** 摘要新鲜度；PATCH /chapters/:id 与 detail 返回时带上（list 不带） */
  summaryState?: SummaryState;
  version: number;
  updatedAt: string;
}

/** C5.4 角色出场记录（按章节顺序） */
export interface CharacterAppearanceItem {
  chapterId: string;
  number: number;
  title: string;
  status: string;
  /** 名字（含别名）在该章正文中出现的次数 */
  count: number;
}

// ===== C4.3-C4.5 人物关系（/compose 关系图） =====

/** PATCH /relations/:id */
export interface UpdateRelationInput {
  type?: string;
  visible?: boolean;
  note?: string | null;
  /** true = 交换方向（from ↔ to） */
  reverse?: boolean;
}

/** PUT /works/:workId/relation-layout：保存拖放后的位置；reset=true 清空回自动布局 */
export interface SaveRelationLayoutInput {
  positions?: Array<{ id: string; x: number; y: number }>;
  reset?: boolean;
}

export interface CharacterRelationDTO {
  id: string;
  workId: string;
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  /** 关系类型：敌对 / 爱 / 盟友 / 利用 / 思念 / 被追 … 自由文本 */
  type: string;
  /** true = 已发生（实线）；false = 暗线/未明（虚线） */
  visible: boolean;
  note: string | null;
}

export interface CreateRelationInput {
  fromId: string;
  toId: string;
  type: string;
  visible?: boolean;
  note?: string;
}

// 章节详情：列表字段 + 正文 ProseMirror JSON + plainText。
/**
 * 摘要新鲜度（编辑器标题栏状态按钮）：
 * - none   还没有摘要
 * - fresh  摘要与当前正文同步（summaryHash === contentHash）
 * - stale  正文改过，摘要需要更新
 * - manual 用户手改过（点击生成 = 明确要求 AI 重写）
 */
export type SummaryState = "none" | "fresh" | "stale" | "manual";

export interface ChapterDetail extends ChapterSummary {
  contentJson: ProseMirrorDoc | null;
  plainText: string | null;
  conflictScore: number | null;
  excitementCount: number | null;
  pacingLabel: string | null;
  // M3 §17.2
  digest: string | null;
  digestVersion: number;
  contentHash: string | null;
  summaryState: SummaryState;
}

// 我们对 ProseMirror JSON 只校验最外壳：必须是 { type: "doc", content: [...] }。
// 内部细节交由 Tiptap 的 schema 在前端保证；后端只做安全 / 字数转换。
export interface ProseMirrorDoc {
  type: "doc";
  content?: ProseMirrorNode[];
  attrs?: Record<string, unknown>;
}

export interface ProseMirrorNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: ProseMirrorNode[];
}

// PATCH /chapters/:id 入参
export interface UpdateChapterInput {
  title?: string;
  status?: ChapterStatus;
  flags?: ChapterFlag[];
  goal?: string | null;
  summary?: string | null;
  digest?: string | null;
  contentJson?: ProseMirrorDoc | null;
  // 乐观锁；客户端必须带；后端比对失败 -> CHAPTER_VERSION_CONFLICT
  version: number;
  // 客户端可传一次该次保存代表的"主动写作时长"（秒，最大 600），用于 UsageDaily.minutesActive
  activeSeconds?: number;
}

export interface CreateChapterInput {
  volumeId?: string; // 不传则落到第一个卷
  title?: string;
  goal?: string | null;
  insertAfter?: string; // chapterId，省略时追加到最后
}

// ----- Volume（卷） -----
export interface VolumeSummary {
  id: string;
  workId: string;
  title: string;
  description: string | null;
  order: number;
  targetChapters: number | null;
  /** 卷下的可见章节数（已软删的不算） */
  chapterCount: number;
  /** 卷下章节字数合计 */
  wordCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateVolumeInput {
  title: string;
  description?: string | null;
  targetChapters?: number | null;
}

export interface UpdateVolumeInput {
  title?: string;
  description?: string | null;
  targetChapters?: number | null;
}

// ----- WorkSummary（§2.10） -----
export interface WorkSummary {
  id: string;
  title: string;
  coverColor: CoverColor;
  coverIcon: CoverIcon;
  tags: string[];
  words: number;
  targetWords: number;
  progress: number;
  lastEditAt: string;
  status: "writing" | "paused" | "done";
}

/** 回收站里的作品。子资源是物理保留的，恢复后内容完整回来。 */
export interface TrashedWorkDTO extends WorkSummary {
  deletedAt: string;
  chapterCount: number;
}

// ----- 分页 -----
export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

// ----- 用户（§2.0 /auth/me） -----
export interface MeResponse {
  id: string;
  email: string | null;
  name: string;
  avatarUrl: string | null;
  mode: "single" | "saas";
  /** SaaS 模式下额外字段 */
  plan?: "free" | "pro" | "team";
  planExpiresAt?: string | null;
  emailVerified?: boolean;
}

// ----- M6.1 邮箱密码鉴权 -----
export interface AuthChallengeResponse {
  active: boolean;
  challenge?: string;
  difficulty?: number;
  ttl?: number;
  /** 已配置并启用 Cloudflare Turnstile 时返回，前端据此渲染官方验证组件 */
  turnstileSiteKey?: string;
}

export interface AuthChallengeProof {
  challenge?: string;
  powSolution?: string;
  turnstileToken?: string;
}

export interface RegisterRequest extends AuthChallengeProof {
  email: string;
  password: string;
  displayName?: string;
}

export interface LoginRequest extends AuthChallengeProof {
  email: string;
  password: string;
  /** 勾选则 refresh token 30d，不勾 12h */
  remember?: boolean;
}

export interface AuthSuccessResponse {
  /** 登录 / 注册成功后返回当前用户基本信息（cookie 已设好，下次请求自动带） */
  user: MeResponse;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ResetPasswordRequest {
  token: string;
  password: string;
}

// ----- M6.2 OAuth -----
/**
 * 一期接入：google / github。
 * mock 仅供开发期 OAUTH_MOCK=true 使用，生产不开放。
 * wechat 留 M6.6（要 ICP 备案）。
 */
export type OAuthProvider = "google" | "github" | "mock";

// ----- M6.3 配额 -----
export type AICategory =
  | "onboarding"
  | "analysis"
  | "polish"
  | "infer"
  | "tools"
  | "other";

export interface QuotaCategoryUsage {
  used: number;
  limit: number; // -1 表示无限
}

export interface QuotaUsageResponse {
  plan: "free" | "pro" | "team";
  planExpiresAt?: string | null;
  /**
   * 限额是否真的会被执行。单机模式（APP_MODE=single）下 `assertCanCall` 直接放行，
   * 用量照常记录但永远拦不住——此时前端只应展示计数，不能画进度条或告警，
   * 否则会出现"70 / 60 已超限"这种既超限又毫无后果的数字。
   */
  enforced: boolean;
  /** 今日（UTC+8）累计 */
  today: {
    /** 总调用数（含所有 category） */
    aiCalls: QuotaCategoryUsage;
    /** 按 category 细分（key = AICategory） */
    byCategory: Partial<Record<AICategory, QuotaCategoryUsage>>;
  };
  /** 本月累计 */
  month: {
    /** 单位 micro USD（前端按 1e6 转 USD） */
    costMicroUsd: { used: number; limit: number };
  };
  /** YYYY-MM-DD UTC+8 */
  asOfDay: string;
  /** YYYY-MM */
  asOfMonth: string;
}

// ----- Dashboard（§2.10） -----
export interface TodayStats {
  words: number;
  minutes: number;
  chapters: number;
  aiCalls: number;
}

export interface DashboardResponse {
  greeting: { name: string; subtitle: string };
  today: TodayStats;
  recent: WorkSummary[];
  pinned: WorkSummary[];
  totals: { works: number; chapters: number; words: number };
  /**
   * 最近编辑的那一章：工作台第一屏「继续写作」的落点。
   * 之前工作台顶部和下方列的是同一批作品，回到上次写的位置还得点两三下。
   */
  continueWriting?: {
    workId: string;
    workTitle: string;
    chapterId: string;
    chapterNumber: number;
    chapterTitle: string;
    wordCount: number;
    /** 正文最后约 80 字，帮作者想起写到哪 */
    tail: string;
    updatedAt: string;
  } | null;
}

// ----- 创建作品入参（§2.10 POST /works） -----
export interface CreateWorkInput {
  title: string;
  coverColor?: CoverColor;
  coverIcon?: CoverIcon;
  tags?: string[];
  targetWords?: number;
  oneLiner?: string; // 一句话简介，写到 onboarding
}

// ----- 作品详情（GET /works/:id 返回，比 WorkSummary 多五字段故事内核） -----
export interface WorkDetail extends WorkSummary {
  genre: string | null;
  style: string | null;
  core: {
    desire: string | null;
    obstacle: string | null;
    flaw: string | null;
    conflict: string | null;
    cost: string | null;
  };
}

// ----- 更新作品（PATCH /works/:id） -----
// `null` 表示清空对应字段，`undefined` 表示不动。
export interface UpdateWorkInput {
  title?: string;
  genre?: string | null;
  style?: string | null;
  tags?: string[];
  targetWords?: number;
  status?: "writing" | "paused" | "done";
  coreDesire?: string | null;
  coreObstacle?: string | null;
  coreFlaw?: string | null;
  coreConflict?: string | null;
  coreCost?: string | null;
}

// =============================================================================
// 创建引导（OnboardingDraft）— §2.11 / §13.10
// =============================================================================

// AI 生成的角色草稿（Step 4 产物，commit 时写 Character）
/**
 * §16.6 onboard_character_seed 输出（与 worker schema 对齐）
 * worker 强制 hero/villain/ally 三角必出。
 */
export interface OnboardingCharacterDraft {
  name: string;
  roleType: "hero" | "heroine" | "villain" | "ally" | "mystery" | "other";
  /** 20-120 字简介 */
  intro: string;
  /** 10-80 字动机 */
  motivation: string;
  /** 10-80 字外观 */
  appearance: string;
  /** 内心缺陷（老草稿没有） */
  flaw?: string;
  /** 0-6 个标签，每个 ≤ 8 字 */
  tags: string[];
  /** Step 5 用户勾选才会落库；undefined = 默认勾选 */
  selected?: boolean;
}

// AI 生成的世界规则草稿
/**
 * §16.6 onboard_world_seed 输出（与 worker schema 对齐）
 */
export interface OnboardingRuleDraft {
  category: "power" | "race" | "geo" | "rule" | "history";
  /** 2-30 字标题 */
  title: string;
  /** 10-80 字摘要 */
  summary: string;
  /** 30-300 字详细说明 */
  desc: string;
  /** Step 5 用户勾选才会落库；undefined = 默认勾选 */
  selected?: boolean;
}

export interface OnboardingOutlineDraft {
  act1: string;
  act2: string;
  act3: string;
  // 卷标题（M-OutlineLite 起新增；老草稿可能没有，commit 时回退到「卷一/卷二/卷三」）
  act1Title?: string;
  act2Title?: string;
  act3Title?: string;
}

export interface OnboardingDraft {
  id: string;
  step: number; // 1..5
  // Step 1
  oneLiner: string | null;
  // Step 2
  desire: string | null;
  obstacle: string | null;
  flaw: string | null;
  conflict: string | null;
  cost: string | null;
  // Step 3
  genre: string | null;
  labels: string[];
  style: string | null;
  // Step 4 AI 产物
  generatedTitles: string[];
  generatedSummary: string | null;
  generatedRules: OnboardingRuleDraft[];
  generatedChars: OnboardingCharacterDraft[];
  generatedOutline: OnboardingOutlineDraft | null;
  // Step 5 commit
  committedAt: string | null;
  workId: string | null;
  // M2 §16.8 generation status（AI 生成）
  generationStatus: "idle" | "running" | "succeeded" | "failed" | null;
  generationError: string | null;
  lastGeneratedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// PATCH 入参：所有字段可选；后端会忽略未变化字段
export interface UpdateOnboardingInput {
  step?: number;
  oneLiner?: string | null;
  desire?: string | null;
  obstacle?: string | null;
  flaw?: string | null;
  conflict?: string | null;
  cost?: string | null;
  genre?: string | null;
  labels?: string[];
  style?: string | null;
  generatedTitles?: string[];
  generatedSummary?: string | null;
  generatedRules?: OnboardingRuleDraft[];
  generatedChars?: OnboardingCharacterDraft[];
  generatedOutline?: OnboardingOutlineDraft | null;
}

// commit 入参：用户在 Step 5 最终选定的内容
export interface CommitOnboardingInput {
  title: string; // 通常来自 generatedTitles[i]
  targetWords?: number; // 默认 50 万
  // 想要落库的角色 / 规则的 index（基于 generatedChars / generatedRules）
  // 如果数组为空 = 一个都不落
  selectedCharIndices?: number[];
  selectedRuleIndices?: number[];
}

export interface CommitOnboardingResponse {
  workId: string;
  firstChapterId: string;
}

// =============================================================================
// Character / WorldEntry / Foreshadow（§2.7 ~ §2.8 列表）
// =============================================================================

export type CharacterRoleType =
  | "hero"
  | "heroine"
  | "villain"
  | "ally"
  | "mystery"
  | "other";

export interface CharacterSummary {
  id: string;
  workId: string;
  name: string;
  aliases: string[];
  roleType: CharacterRoleType;
  age: number | null;
  intro: string | null;
  desire: string | null;
  flaw: string | null;
  arc: string | null;
  arcStage: number;
  arcProgress: number;
  avatarUrl: string | null;
  gradient: string | null;
  tagColor: string | null;
  currentEmotion: string | null;
  recentChange: string | null;
  /** 作者手改弧线的时间；非空时 AI 体检不再覆盖 arcStage/arcProgress/currentEmotion/recentChange */
  arcEditedAt: string | null;
  /** 弧线状态截至第几章（AI 写入时记录；从未追踪过为 null） */
  arcAsOfChapter: number | null;
  /** 人物关系图上作者拖放的位置；null = 自动布局 */
  graphX?: number | null;
  graphY?: number | null;
  updatedAt: string;
}

export interface CreateCharacterInput {
  name: string;
  roleType?: CharacterRoleType;
  aliases?: string[];
  age?: number;
  intro?: string;
  desire?: string;
  flaw?: string;
  arc?: string;
  gradient?: string;
  tagColor?: string;
}

// `null` 表示清空对应字段，`undefined` 表示不动（同 UpdateWorkInput 约定）。
export interface UpdateCharacterInput {
  name?: string;
  roleType?: CharacterRoleType;
  aliases?: string[];
  age?: number | null;
  intro?: string | null;
  desire?: string | null;
  flaw?: string | null;
  arc?: string | null;
  gradient?: string | null;
  tagColor?: string | null;
  /** 弧线四项：手填即锁定，AI 体检不再覆盖（0 未展开 / 1 起点 / 2 受挫 / 3 转变 / 4 完成） */
  arcStage?: number;
  arcProgress?: number;
  currentEmotion?: string | null;
  recentChange?: string | null;
  /** true = 解除手动锁定，交还 AI 跟踪 */
  arcTrackedByAi?: boolean;
}

/** 弧线阶段文案，与 worker 端 prompt 定义一致 */
export const ARC_STAGES = ["未展开", "起点", "受挫", "转变", "完成"] as const;

export type WorldCategory = "power" | "race" | "geo" | "rule" | "history";

export interface WorldEntrySummary {
  id: string;
  workId: string;
  category: WorldCategory;
  title: string;
  summary: string | null;
  desc: string | null;
  rules: string[];
  pinned: boolean;
  /** 禁忌条目（红色标识；写反派戏时快速翻阅） */
  forbidden: boolean;
  /** 年代（自由文本，如「三百年前」「断灵纪元 12 年」「-300」）；时间线视图按它排序 */
  timelineYear: string | null;
  updatedAt: string;
}

export interface CreateWorldEntryInput {
  category: WorldCategory;
  title: string;
  summary?: string;
  desc?: string;
  rules?: string[];
  pinned?: boolean;
  forbidden?: boolean;
  timelineYear?: string;
}

// `null` 表示清空对应字段，`undefined` 表示不动。
export interface UpdateWorldEntryInput {
  category?: WorldCategory;
  title?: string;
  summary?: string | null;
  desc?: string | null;
  rules?: string[];
  pinned?: boolean;
  forbidden?: boolean;
  timelineYear?: string | null;
}

export type ForeshadowStatus = "planned" | "active" | "resolved" | "dropped";

export interface ForeshadowSummary {
  id: string;
  workId: string;
  title: string;
  description: string | null;
  plantedAt: string | null;
  expectedAt: string | null;
  resolvedAt: string | null;
  status: ForeshadowStatus;
  importance: number;
  updatedAt: string;
}

export interface CreateForeshadowInput {
  title: string;
  description?: string;
  plantedAt?: string;
  expectedAt?: string;
  resolvedAt?: string;
  status?: ForeshadowStatus;
  importance?: number;
}

export type UpdateForeshadowInput = Partial<CreateForeshadowInput>;

// ============================================================================
// §9 M5 导出 / 通知 / 设置
// ============================================================================

export type ExportFormat = "txt" | "markdown" | "epub" | "pdf" | "report_pdf";
export type ExportScope = "full" | "volume" | "chapter";
export type ExportStatus = "pending" | "running" | "succeeded" | "failed";

export interface CreateExportInput {
  format: ExportFormat;
  /** 默认 "full" */
  scope?: ExportScope;
  /** scope=volume → volumeId；scope=chapter → chapterId；scope=full 时忽略 */
  scopeId?: string;
  /** 是否携带批注。MVP 阶段 ProseMirror 暂未实现，先留字段不影响输出 */
  includeAnnotations?: boolean;
  /** 是否携带 AI 生成痕迹标记。MVP 阶段忽略，先留字段 */
  includeAiMarks?: boolean;
}

export interface ExportTaskDTO {
  id: string;
  workId: string;
  workTitle: string;
  format: ExportFormat;
  scope: ExportScope;
  scopeId: string | null;
  status: ExportStatus;
  progress: number;
  /** 单机模式：相对 /api/v1/exports/:id/download；多租户模式：S3 presigned url */
  downloadUrl: string | null;
  fileMime: string | null;
  fileSizeBytes: number | null;
  expiresAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface CreateExportResponse {
  taskId: string;
}

// ----- 通知 -----

export type NotificationCategory = "task" | "analysis" | "system" | "mention";

export interface NotificationDTO {
  id: string;
  category: NotificationCategory;
  title: string;
  summary: string | null;
  link: string | null;
  refTaskId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface ListNotificationsResponse {
  items: NotificationDTO[];
  /** 未读总数（不分页） */
  unreadCount: number;
  nextCursor: string | null;
}

// ----- 设置 -----

// ============================================================================
// 场景 —— 小说的最小叙事单位（地点 / 时间 / 视角 任一切换即换场）
// ============================================================================

export interface SceneSummary {
  id: string;
  chapterId: string;
  /** 章内顺序，0 开始 */
  order: number;
  title: string | null;
  povCharacterId: string | null;
  /** 视角人物名（后端 join 出来，省一次查询） */
  povName?: string | null;
  location: string | null;
  storyTime: string | null;
  goal: string | null;
  outcome: string | null;
  wordCount: number;
  conflictScore: number | null;
  excitementCount: number | null;
}

/** 只有元信息可改；order / plainText / wordCount 由正文派生，不接受外部写入 */
export interface UpdateSceneInput {
  title?: string | null;
  povCharacterId?: string | null;
  location?: string | null;
  storyTime?: string | null;
  goal?: string | null;
  outcome?: string | null;
}

/**
 * suggest_scenes 任务的输出：AI 认为这一章该怎么分场。
 *
 * 它给不出文档位置（模型看到的是纯文本），只能给 anchorText——
 * 这一场第一段的开头原文，由前端在文档里精确匹配后决定插在哪。
 */
export interface SceneSplitProposal {
  title: string;
  location?: string | null;
  storyTime?: string | null;
  goal?: string | null;
  anchorText: string;
}

export interface SuggestScenesOutput {
  scenes: SceneSplitProposal[];
}

// ============================================================================
// 章节版本快照
// ============================================================================

/** manual=用户主动存档 / pre_ai=AI 改写前自动存 / pre_restore=恢复其它版本前存当前 */
export type ChapterRevisionReason = "manual" | "pre_ai" | "pre_restore";

/** 列表项：不带正文，避免一次拉几十份全文 */
export interface ChapterRevisionSummary {
  id: string;
  chapterId: string;
  reason: ChapterRevisionReason;
  /** pre_ai 时是被触发的 taskType；manual 时是用户备注 */
  note: string | null;
  wordCount: number;
  createdAt: string;
}

export interface ChapterRevisionDetail extends ChapterRevisionSummary {
  contentJson: ProseMirrorDoc | null;
  plainText: string | null;
}

export interface CreateChapterRevisionInput {
  reason?: ChapterRevisionReason;
  note?: string | null;
}

export interface RestoreChapterRevisionResponse {
  /** 恢复后的章节（version 已 +1） */
  chapter: ChapterDetail;
  /** 恢复前自动存下的那份当前稿，后悔了还能再回去 */
  backupRevisionId: string;
}

export interface UserSettingsDTO {
  // 写作偏好
  /** 停笔多久后自动保存（秒，1-10） */
  autoSaveInterval: number;
  /** cjk_strict：中日韩按字、拉丁按词、标点不计；char：所有非空白字符（含标点，多数投稿平台口径） */
  wordCountMode: "cjk_strict" | "char";
  /**
   * AI 续写 / 改写时带几章前文摘要。
   * -1 = 从当前章一路带到第 1 章；0 = 不带前文；默认 3。
   * 实际条数仍受上下文字符预算约束，超出时保留离当前章最近的若干章。
   */
  contextPrevChapters: number;
  /**
   * 创作类任务的温度偏移（-0.3 ~ +0.4，默认 0）。
   * 不是绝对温度：各任务基准温度刻意分档（体检 0.2 / 金句 0.95），
   * 偏移只叠加到创作类任务（续写 / 改写 / 润色 / 灵感 / 建书 / 工作台工具），
   * 体检、摘要、一致性这些分析类任务始终用基准低温，不受影响。
   */
  aiTemperatureOffset: number;
  /** top_p（0.1 ~ 1）；null = 不传该参数 */
  aiTopP: number | null;
  /** 重复惩罚（0 ~ 2），只作用于纯文本创作任务 */
  aiFrequencyPenalty: number;
  /** 话题新鲜度惩罚（0 ~ 2），只作用于纯文本创作任务 */
  aiPresencePenalty: number;
  // 外观
  themeMode: "light" | "dark";
  // 快捷键
  shortcuts: Record<string, string> | null;
  updatedAt: string;
}

export interface UpdateUserSettingsInput {
  autoSaveInterval?: number;
  wordCountMode?: "cjk_strict" | "char";
  /** -1 = 全部前文，0 = 不带，其余为章数 */
  contextPrevChapters?: number;
  aiTemperatureOffset?: number;
  aiTopP?: number | null;
  aiFrequencyPenalty?: number;
  aiPresencePenalty?: number;
  themeMode?: "light" | "dark";
  shortcuts?: Record<string, string> | null;
}

// ============================================================================
// §C.5 M7.1.1 — AI 写作记录（跨作品历史）
// ============================================================================

/** 任务的 5 个状态（与 Prisma AITask.status 对齐） */
export type AITaskStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

/** 一条历史项（列表用） */
export interface AITaskHistoryItem {
  id: string;
  type: string;
  /** 6 大类：paragraph_gen / paragraph_rewrite / polish / inspire / chapter_analysis / work_analysis / onboarding */
  category: string;
  status: AITaskStatus;
  progress: number;
  /** 由 type + 关联实体推导的人类可读标题 */
  displayTitle: string;
  /** 关联作品（可能为 null：onboarding / 未挂作品的任务） */
  workId: string | null;
  workTitle: string | null;
  workCoverColor: string | null;
  /** 关联章节（仅 chapter 级任务有） */
  chapterId: string | null;
  chapterNumber: number | null;
  chapterTitle: string | null;
  /** 父任务 id；本身就是父任务时为 null */
  parentTaskId: string | null;
  /** 本身是否是父任务（onboard_seed_all / analyze_full / consistency_full） */
  isParent: boolean;
  /** 子任务数量（仅父任务有意义） */
  childrenCount: number;
  /** 用户 input 的预览（截前 100 字） */
  inputPreview: string | null;
  /** output 的预览（截前 200 字；inspire 类截 items[0]） */
  outputPreview: string | null;
  /** 错误 code（仅 failed 时有） */
  errorCode: string | null;
  errorMessage: string | null;
  /** LLM 用量 */
  modelUsed: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  /** 单位 micro USD（前端 / 1e6 = USD） */
  costMicroUsd: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

/** 完整详情（详情侧栏用，包含 input / output / error 全量 JSON） */
export interface AITaskHistoryDetail extends AITaskHistoryItem {
  input: unknown;
  output: unknown;
  error: unknown;
}

/** 列表查询参数 */
export interface AITaskHistoryQuery {
  /** 6 大类：paragraph_gen / paragraph_rewrite / polish / inspire / chapter_analysis / work_analysis / onboarding */
  category?: string;
  /** 单 type，如 continue_paragraph */
  type?: string;
  status?: AITaskStatus;
  workId?: string;
  /** ISO 时间，仅返此时间之后创建的 */
  since?: string;
  until?: string;
  /** 仅父任务（隐藏 onboard_seed_all / analyze_full / consistency_full 的子任务） */
  parentOnly?: boolean;
  /** 隐藏用户 hide 过的；默认 false（不展示已 hide 的） */
  includeHidden?: boolean;
  cursor?: string;
  limit?: number;
}

/** 顶部统计带 */
export interface AITaskHistoryStats {
  /** 今日任务数（succeeded + failed + cancelled，不含 pending/running） */
  todayCount: number;
  /** 本月任务数 */
  monthCount: number;
  /** 本月成本（micro USD） */
  monthCostMicroUsd: number;
  /** 本月成功率 0-1 */
  monthSuccessRate: number;
  /** 按类别本月任务数（key = category） */
  monthByCategory: Record<string, number>;
}

export interface RerunAITaskResponse {
  taskId: string;
}

// ============================================================================
// §C.6 M7.1.2 — 作品数据（跨作品 stats）
// ============================================================================

export interface WorkStatsOverview {
  /** 累计字数（全部作品） */
  totalWords: number;
  /** 累计章节数（不含已删） */
  totalChapters: number;
  /** 创作天数（UsageDaily 中 wordsWritten>0 的天数） */
  totalDays: number;
  /** 累计 AI 成本（micro USD） */
  totalCostMicroUsd: number;
  /** 累计 AI 任务数 */
  totalAiCalls: number;
  /** 作品数 */
  totalWorks: number;
}

export interface WorkStatsTimeseriesPoint {
  /** UTC+8 日期 / 月份 */
  bucket: string;
  /** 字数 / 成本 / 任务数（取决于 metric） */
  value: number;
}

export interface WorkStatsTimeseries {
  metric: "words" | "cost" | "aiCalls" | "minutes";
  period: "day" | "week" | "month";
  points: WorkStatsTimeseriesPoint[];
}

/** 24×7 矩阵：weekday(0=周日) × hour(0-23) → 字数 */
export interface WorkStatsHeatmap {
  /** 12 周内的小时分布；length = 7 * 24 = 168 */
  cells: Array<{ weekday: number; hour: number; words: number; sessions: number }>;
  /** 数据来源说明：v1 阶段是"基于 Chapter.updatedAt 的近似"还是"UsageHourly 精确" */
  approximation: "chapter-updated-at" | "usage-hourly";
}

export interface WorkStatsByWorkItem {
  workId: string;
  title: string;
  coverColor: string;
  totalWords: number;
  targetWords: number;
  /** 0-1 */
  progress: number;
  totalChapters: number;
  /** 该作品累计 AI 任务数 */
  aiCalls: number;
  /** 该作品累计 AI 成本（micro USD） */
  costMicroUsd: number;
  lastEditAt: string | null;
}

export interface WorkStatsAiBreakdown {
  /** 按 6 大类聚合：paragraph_gen / paragraph_rewrite / polish / inspire / chapter_analysis / work_analysis / onboarding */
  byCategory: Array<{
    category: string;
    count: number;
    costMicroUsd: number;
  }>;
  /** 总和（饼图 100% 校验） */
  totalCount: number;
  totalCostMicroUsd: number;
}

// ============================================================================
// §C.3 M7.1.3 — 人物库（跨作品角色）
// ============================================================================

export interface CrossWorkCharacterItem extends CharacterSummary {
  workTitle: string;
  workCoverColor: string;
  /** 出场章节数（基于 CharacterAppearance 聚合） */
  appearances: number;
  /** 该角色未解决的体检 issue 数（按 high+mid 计） */
  unresolvedIssueCount: number;
  /** 体检状态：none(未跑过) / ok(全 resolved) / warn(有 mid) / danger(有 high) */
  consistencyStatus: "none" | "ok" | "warn" | "danger";
}

export interface CrossWorkCharacterQuery {
  workId?: string;
  roleType?: CharacterRoleType;
  /** 全文搜索：姓名 / 别名 / 简介 */
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface CloneCharacterInput {
  targetWorkId: string;
  /** 是否同时复制关系网；默认 false */
  includeRelations?: boolean;
}

// ============================================================================
// §C.4 M7.1.4 — 世界观设定（跨作品 + 模板）
// ============================================================================

export interface CrossWorkWorldEntryItem extends WorldEntrySummary {
  workTitle: string;
  workCoverColor: string;
  /** 该规则被多少章节关联（WorldEntryChapter） */
  usedInChapterCount: number;
}

export interface CrossWorkWorldEntryQuery {
  workId?: string;
  category?: WorldCategory;
  flag?: "pinned" | "forbidden";
  /** 全文搜索：标题 / 摘要 / 详述 */
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface WorldTemplateDTO {
  id: string;
  name: string;
  description: string | null;
  category: WorldCategory;
  /** 引用的 WorldEntry id 列表 */
  entryIds: string[];
  /** 这些条目的 title 缓存（用于列表展示，避免再查） */
  entryTitles: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateWorldTemplateInput {
  name: string;
  description?: string;
  category: WorldCategory;
  entryIds: string[];
}

export interface UpdateWorldTemplateInput {
  name?: string;
  description?: string;
  entryIds?: string[];
}

export interface ApplyWorldTemplateInput {
  targetWorkId: string;
}

export interface ApplyWorldTemplateResponse {
  /** 新建的 WorldEntry id 列表 */
  createdEntryIds: string[];
  /** 目标作品已有同分类同名设定而跳过的条目标题 */
  skippedTitles: string[];
}

// ===== M7.2.1 灵感库 =====

export type InspirationKind =
  | "opening"
  | "event"
  | "villain"
  | "supporting"
  | "punchline"
  | "twist"
  | "custom";

export type InspirationSource = "ai" | "manual" | "selection";

/** C.1 灵感状态：未用 / 已用（插入过正文）/ 已归档 */
export type InspirationStatus = "unused" | "used" | "archived";

export interface InspirationItemDTO {
  id: string;
  workId: string | null;
  workTitle: string | null;
  kind: InspirationKind;
  title: string;
  content: string;
  tags: string[];
  source: InspirationSource;
  sourceTaskId: string | null;
  pinned: boolean;
  status: InspirationStatus;
  usedInChapterIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface InspirationListQuery {
  kind?: InspirationKind;
  workId?: string | "global"; // global = 跨作品（workId=null）
  pinnedOnly?: boolean;
  status?: InspirationStatus;
  q?: string; // 全文搜索（title + content + tags）
  cursor?: string;
  limit?: number;
}

export interface InspirationListResponse {
  items: InspirationItemDTO[];
  nextCursor: string | null;
  total: number;
}

export interface CreateInspirationInput {
  workId?: string | null;
  kind: InspirationKind;
  title: string;
  content: string;
  tags?: string[];
  source?: InspirationSource;
  sourceTaskId?: string | null;
}

export interface UpdateInspirationInput {
  workId?: string | null;
  kind?: InspirationKind;
  title?: string;
  content?: string;
  tags?: string[];
  pinned?: boolean;
  status?: InspirationStatus;
}

// ===== M7.2.2 素材库 =====

export type MaterialKind = "scene" | "prop" | "dialog";

export interface MaterialItemDTO {
  id: string;
  workId: string | null;
  workTitle: string | null;
  kind: MaterialKind;
  title: string;
  content: string;
  tags: string[];
  usageCount: number;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MaterialListQuery {
  kind?: MaterialKind;
  workId?: string | "global";
  pinnedOnly?: boolean;
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface MaterialListResponse {
  items: MaterialItemDTO[];
  nextCursor: string | null;
  total: number;
}

export interface CreateMaterialInput {
  workId?: string | null;
  kind: MaterialKind;
  title: string;
  content: string;
  tags?: string[];
}

export interface UpdateMaterialInput {
  workId?: string | null;
  kind?: MaterialKind;
  title?: string;
  content?: string;
  tags?: string[];
  pinned?: boolean;
}

// ===== M7.5 全局搜索（⌘K 命令面板） =====

export interface SearchWorkHit {
  id: string;
  title: string;
  coverColor: string;
  words: number;
  tags: string[];
}

export interface SearchChapterHit {
  id: string;
  number: number;
  title: string;
  workId: string;
  workTitle: string;
  /** plainText 命中时的上下文摘录（命中词前后各 ~30 字）；仅标题命中时为 null */
  snippet: string | null;
}

export interface SearchCharacterHit {
  id: string;
  name: string;
  roleType: string;
  workId: string;
  workTitle: string;
}

export interface SearchWorldEntryHit {
  id: string;
  title: string;
  category: string;
  workId: string;
  workTitle: string;
}

/** GET /search?q= 全局聚合搜索（4 类各 cap 5，userId 隔离） */
export interface GlobalSearchResponse {
  works: SearchWorkHit[];
  chapters: SearchChapterHit[];
  characters: SearchCharacterHit[];
  worldEntries: SearchWorldEntryHit[];
}

/**
 * 新书默认目标字数。
 *
 * 曾经 onboarding 用 50 万、works.create 用 20 万，两处各写各的。50 万是完本长篇的
 * 体量，新书写到三千字时进度条显示 0%，几个月都不会动——进度条要能动才有意义。
 * 统一取"第一卷"量级的 10 万，写长篇的作者到时候改一次即可。
 */
export const DEFAULT_TARGET_WORDS = 100_000;

// =============================================================================
// 备份导入（POST /backup/import）
// =============================================================================

/** 导入以「副本」方式进行：全部换新 id，不覆盖现有数据 */
export interface BackupImportResult {
  works: number;
  chapters: number;
  characters: number;
  worldEntries: number;
  foreshadows: number;
  relations: number;
  inspirations: number;
  materials: number;
  /** 被跳过的行（回收站里的、引用断了的、与现有全局灵感/素材重复的） */
  skipped: number;
  /** 当前账号原本没有设置时才会套用备份里的设置 */
  settingsApplied: boolean;
  /** 新建作品的 id，前端用来提供「打开」入口 */
  workIds: string[];
}
