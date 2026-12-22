export type OpsTab =
  | "overview"
  | "users"
  | "works"
  | "ai"
  | "billing"
  | "system"
  | "settings";

export type OpsFetcher = <T>(
  subpath: string,
  init?: { method?: string; body?: unknown; keyOverride?: string },
) => Promise<T>;

export interface QueueStat {
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  ok: boolean;
}

export interface OverviewData {
  days: number;
  identity: { authBy: "email" | "key" | "single"; email?: string };
  kpis: {
    totalUsers: number;
    newUsersToday: number;
    newUsers7d: number;
    suspendedUsers: number;
    dau: number;
    wau: number;
    totalWorks: number;
    totalChapters: number;
    totalWords: number;
    totalAiTasks: number;
    todayAiCalls: number;
    todayCostMicroUsd: number;
    aiSucceeded: number;
    aiFailed: number;
    aiRunning: number;
    totalCostMicroUsd: number;
    totalTokensIn: number;
    totalTokensOut: number;
  };
  planDistribution: { free: number; pro: number; team: number };
  dailyTrend: Array<{
    day: string;
    newUsers: number;
    activeUsers: number;
    wordsWritten: number;
    aiCalls: number;
    costMicroUsd: number;
  }>;
  aiByType: Array<{
    type: string;
    count: number;
    failed: number;
    costMicroUsd: number;
    avgDurationMs: number | null;
  }>;
  recentFailures: Array<{
    id: string;
    type: string;
    userEmail: string;
    errorMessage: string;
    createdAt: string;
  }>;
  queues: {
    aiTasks: QueueStat;
    exports: QueueStat;
  };
}

export interface UserRow {
  id: string;
  email: string;
  displayName: string | null;
  plan: string;
  planExpiresAt: string | null;
  isSuspended: boolean;
  hasPassword: boolean;
  providers: string[];
  worksCount: number;
  chaptersCount: number;
  totalWords: number;
  minutesActive: number;
  aiTasksCount: number;
  costMicroUsd: number;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface UsersResp {
  total: number;
  page: number;
  pageSize: number;
  summary: { all: number; paid: number; suspended: number };
  items: UserRow[];
}

export interface UserDetailResp {
  user: {
    id: string;
    email: string;
    displayName: string | null;
    plan: string;
    planExpiresAt: string | null;
    isSuspended: boolean;
    hasPassword: boolean;
    providers: Array<{ provider: string; createdAt: string }>;
    activeSessions: number;
    lastSeenAt: string | null;
    createdAt: string;
  };
  quota: {
    todayCalls: number;
    todayCostMicroUsd: number;
    monthCalls: number;
    monthCostMicroUsd: number;
  };
  works: Array<{
    id: string;
    title: string;
    status: string;
    genre: string | null;
    chaptersCount: number;
    totalWords: number;
    updatedAt: string;
  }>;
  recentTasks: Array<{
    id: string;
    type: string;
    status: string;
    model: string | null;
    costMicroUsd: number | null;
    errorMessage: string | null;
    durationMs: number | null;
    createdAt: string;
  }>;
}

export interface WorkRow {
  id: string;
  title: string;
  genre: string | null;
  tags: string[];
  status: string;
  targetWords: number;
  volumesCount: number;
  chaptersCount: number;
  charactersCount: number;
  worldEntriesCount: number;
  totalWords: number;
  userId: string;
  userEmail: string;
  userName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorksResp {
  total: number;
  page: number;
  pageSize: number;
  items: WorkRow[];
}

export interface AiTaskRow {
  id: string;
  type: string;
  category: string;
  status: string;
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costMicroUsd: number | null;
  errorMessage: string | null;
  errorRaw: string | null;
  durationMs: number | null;
  createdAt: string;
  userEmail: string;
  userName: string | null;
  workTitle: string | null;
}

export interface AiTasksResp {
  models: Array<{
    model: string;
    calls: number;
    costMicroUsd: number;
    tokensIn: number;
    tokensOut: number;
  }>;
  items: AiTaskRow[];
}

export interface SiteSettingsData {
  siteName: string;
  registrationEnabled: boolean;
  defaultPlan: "free" | "pro" | "team";
  announcement: string;
}

export interface RuntimeInfo {
  appMode: string;
  llmBaseUrl: string;
  llmModel: string;
  llmMock: boolean;
  llmThinking: string;
  oauthProviders: string[];
  smtpConfigured: boolean;
  appPublicUrl: string;
  uptimeSeconds: number;
  nodeVersion: string;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  memoryHeapTotalMb: number;
}

export interface SystemHealthResp {
  db: { ok: boolean; latencyMs: number; sizeMb: number };
  redis: { ok: boolean; latencyMs: number; memory: string };
  queues: { aiTasks: QueueStat; exports: QueueStat };
  tables: Array<{ name: string; count: number }>;
  runtime: RuntimeInfo;
}

export const TASK_LABELS: Record<string, string> = {
  onboard_seed_all: "开书初始设定（总任务）",
  onboard_titles: "开书书名生成",
  onboard_chapter1_outline: "首章细纲生成",
  onboard_three_act: "三幕骨架生成",
  onboard_character_seed: "初始人物生成",
  onboard_world_seed: "初始世界观生成",
  chapter_summary: "章节摘要",
  chapter_digest: "章节深层 Digest",
  continue_paragraph: "段落续写",
  continue_dialog: "对话续写",
  continue_action: "动作续写",
  continue_psych: "心理续写",
  continue_to_end: "写到章末",
  enhance_conflict: "增强冲突",
  add_excitement: "加爽点",
  tune_pacing: "调节奏",
  restyle: "换文风",
  plant_foreshadow: "埋伏笔",
  bubble_rewrite: "自由改写",
  polish_full: "综合润色",
  polish_visual: "增强画面感",
  polish_compress: "精简去水",
  polish_emotion: "情绪渗透",
  polish_ooc: "修复 OOC",
  polish_style: "统一文风",
  inspire_openings: "开头灵感",
  inspire_twists: "转折灵感",
  inspire_quotes: "金句灵感",
  inspire_details: "细节灵感",
  stuck_suggestions: "我卡住了建议",
  chapter_check: "单章体检",
  analyze_full: "全书体检",
  impact_analysis: "改动影响",
  consistency_character: "人物一致性检查",
  consistency_world_rule: "世界观规则检查",
  pacing_check: "节奏诊断",
  core_check: "故事内核偏离检查",
  suggest_scenes: "AI 建议分场",
  extract_hooks: "提取本章伏笔",
  summarize_chapter: "生成本章梗概",
};

export function taskLabel(type: string): string {
  return TASK_LABELS[type] ?? type;
}

export const WORK_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  writing: { label: "连载中", cls: "bg-brand-soft text-brand" },
  ongoing: { label: "连载中", cls: "bg-brand-soft text-brand" },
  completed: { label: "已完结", cls: "bg-success/10 text-success" },
  paused: { label: "暂停", cls: "bg-warn/10 text-warn" },
  archived: { label: "已归档", cls: "bg-bg text-text-mute" },
};
