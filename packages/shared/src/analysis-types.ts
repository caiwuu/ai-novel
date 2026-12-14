/**
 * §18 M4 体检与一致性引擎 — 前后端共享类型。
 */

// 与 Prisma ConsistencyIssue.scope 同枚举
export const ISSUE_SCOPES = [
  "character",
  "world_entry",
  "foreshadow",
  "core",
  "pacing",
  "chapter",
  // 全书时间线（scopeId = workId）：跨章的时间 / 地点连续性问题不属于任何单章
  "timeline",
] as const;
export type IssueScope = (typeof ISSUE_SCOPES)[number];

export const ISSUE_LEVELS = ["high", "mid", "low"] as const;
export type IssueLevel = (typeof ISSUE_LEVELS)[number];

export const ISSUE_CATEGORIES = [
  "ooc",               // 角色行为脱离 flaw / arc
  "rule_break",        // 违反世界规则
  "foreshadow_lost",   // 伏笔超 N 章未推进
  "pacing_low",        // 连续多章节奏低谷
  "dialog_overflow",   // 对话占比过高
  "core_drift",        // 五字段在多章被弱化 / 漂移
  "excitement_lack",   // 缺爽点
  "goal_unclear",      // 本章目标未达成 / 不清晰
  "timeline_break",    // 跨章时间 / 地点对不上（昨夜下雨、今晨说昨天晴）
  "pov_break",         // 视角人物知道了他不可能知道的事
] as const;
export type IssueCategory = (typeof ISSUE_CATEGORIES)[number];

export type IssueResolvedBy = "user" | "ai_rerun";

export interface ConsistencyIssueDTO {
  id: string;
  workId: string;
  scope: IssueScope;
  scopeId: string;
  level: IssueLevel;
  category: IssueCategory;
  title: string;
  chapterRefs: string[];
  detail: string | null;
  fix: string | null;
  taskId: string | null;
  resolvedAt: string | null; // ISO
  resolvedBy: IssueResolvedBy | null;
  createdAt: string;
}

// ===========================================================================
// chapter_check 单章体检 LLM 输出
// ===========================================================================

export interface ChapterCheckOutput {
  conflictScore: number;       // 0-10
  excitementCount: number;     // 0-20，本章爽点出现次数
  // dialogRatio 不在 LLM 输出里：由 analyze-writer.computeDialogRatio
  // 从正文精确统计（引号内字符 / 总字符）后直接写 Chapter.dialogRatio
  goalDelivered: "yes" | "partial" | "no";
  pacingLabel: "铺垫" | "冲突" | "爽点" | "舒缓";
  issues: Array<{
    level: IssueLevel;
    // 单章 chapter_check 只产出"本章可发现"的 6 类
    category:
      | "ooc"
      | "rule_break"
      | "pacing_low"
      | "dialog_overflow"
      | "excitement_lack"
      | "goal_unclear";
    title: string;
    detail: string;
    fix?: string;
  }>;
}

// ===========================================================================
// pacing_check / core_check 输出
// ===========================================================================

export interface PacingCheckOutput {
  points: Array<{
    chapter: number;
    label: ChapterCheckOutput["pacingLabel"];
    score: number; // 0-100
  }>;
  lows: Array<{
    startChapter: number;
    endChapter: number;
    suggestion: string;
  }>;
}

export interface CoreCheckOutput {
  score: number; // 0-100，五字段整体保真度
  drifted: Array<{
    field: "desire" | "obstacle" | "flaw" | "conflict" | "cost";
    severity: IssueLevel;
    why: string; // 为什么判断为漂移
    chapterRefs: string[];
  }>;
}

// ===========================================================================
// AnalysisReport — 全书一份，前端 /analyze 主显示
// ===========================================================================

export interface AnalysisMetric {
  name:
    | "对话占比"
    | "冲突密度"
    | "爽点频率"
    | "节奏均衡"
    | "伏笔回收率"
    | "信息密度"
    | "角色活跃"
    | "内核保真";
  /**
   * 本次实测值；`null` = 这一项这次没测（章节数不够 / 子任务失败 / 从未跑过章节体检）。
   * 不能用兜底常数冒充实测——用户会拿它去改稿。
   */
  current: number | null;
  baseline: number;
  betterThanBaseline: boolean;
  unit: "ratio" | "count_per_chapter" | "score" | "percent";
  /** current 为 null 时告诉用户为什么没测到。 */
  unmeasuredReason?: string;
  /**
   * baseline 从哪来。
   * 需求文档写的是「与同类均值对比」，但系统里没有任何跨作品/跨用户的统计源，
   * 实际拿的是这本书上一次体检的值，首次则是一个写死的经验值。
   * 把来源如实标出来，展示端才能说「vs 上次」而不是撒谎说「vs 同类均值」。
   */
  baselineSource?: "previous_report" | "initial_default";
  /**
   * 该指标是不是越高越好。
   * `null` = 没有好方向（对话占比太低像剧本梗概、太高像聊天记录，只报变化不判好坏）。
   * `undefined` = M4 早期的老报告，展示端按 true 兼容。
   */
  higherIsBetter?: boolean | null;
}

export interface AnalysisReportPayload {
  workId: string;
  generatedAt: string;
  basis: { chapters: number; words: number; digestCovered: number };
  overallScore: number; // 0-100
  metrics: AnalysisMetric[];
  pacing: PacingCheckOutput;
  characterActivity: Array<{
    characterId: string;
    /** 生成报告时的角色名快照；M4 之前的老报告没有这个字段。 */
    name?: string | null;
    /** CharacterAppearance.count 之和（全书出场次数）。 */
    appearances?: number;
    /** 占全书总出场次数的比例，0-1。 */
    share: number;
  }>;
  // issue 详情前端按 reportId 二次查 ConsistencyIssue
  issuesSummary: { high: number; mid: number; low: number };
}

export interface AnalysisReportDTO {
  id: string;
  workId: string;
  generatedAt: string; // ISO
  basisChapters: number;
  basisWords: number;
  payload: AnalysisReportPayload;
}

// ===========================================================================
// API 入参 / 响应
// ===========================================================================

export interface ListIssuesQuery {
  level?: IssueLevel;
  scope?: IssueScope;
  resolved?: boolean;
  chapterId?: string;
  /** 按具体对象过滤（角色 id / 世界规则 id），配合 scope 使用 */
  scopeId?: string;
}

export interface UpdateIssueInput {
  resolved: boolean;
  note?: string;
}

export interface RunAnalyzeResponse {
  parentTaskId: string;
  skipped?: true;       // 5min 防抖时直接返回旧 reportId
  cachedReportId?: string;
}

export interface RunChapterCheckResponse {
  taskId: string;
  skipped?: true;       // contentHash 没变
  cachedAt?: string;
}
