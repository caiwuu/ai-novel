/**
 * 后端 API 客户端：封装 §0.4 错误响应规范，统一为 `ApiError` 抛出。
 *
 * 用法：
 *   const me = await api.get<MeResponse>("/auth/me");
 *   const created = await api.post<WorkSummary>("/works", { title: "..." });
 */
import type {
  CreateImpactInput,
  ImpactRunDetail,
  ImpactRunSummary,
  ImportManuscriptInput,
  ImportManuscriptResult,
  UpdateImpactFeedbackInput,
} from "@ai-novel/shared";
import type {
  BackupImportResult,
  AITaskHistoryDetail,
  AITaskHistoryItem,
  AITaskHistoryQuery,
  AITaskHistoryStats,
  ChapterRevisionDetail,
  ChapterRevisionSummary,
  CreateChapterRevisionInput,
  RestoreChapterRevisionResponse,
  SceneSplitProposal,
  SceneSummary,
  SuggestScenesOutput,
  UpdateSceneInput,
  AITaskStatus,
  AnalysisReportDTO,
  ApplyWorldTemplateInput,
  ApplyWorldTemplateResponse,
  CharacterRoleType,
  CloneCharacterInput,
  CreateWorldTemplateInput,
  CrossWorkCharacterItem,
  CrossWorkCharacterQuery,
  CrossWorkWorldEntryItem,
  CrossWorkWorldEntryQuery,
  CreateInspirationInput,
  CreateMaterialInput,
  GlobalSearchResponse,
  InspirationItemDTO,
  InspirationKind,
  InspirationListQuery,
  InspirationListResponse,
  InspirationSource,
  MaterialItemDTO,
  MaterialKind,
  MaterialListQuery,
  MaterialListResponse,
  UpdateInspirationInput,
  UpdateMaterialInput,
  UpdateWorldTemplateInput,
  ToolCharacterBatchInput,
  ToolCharacterBatchOutput,
  ToolCoreSuggestInput,
  ToolCoreSuggestOutput,
  ToolInspireSeedsInput,
  ToolInspireSeedsOutput,
  ToolKind,
  ToolOutlineGenInput,
  ToolOutlineGenOutput,
  ToolRunResponse,
  ToolWorldBatchInput,
  ToolWorldBatchOutput,
  WorldTemplateDTO,
  WorkStatsAiBreakdown,
  WorkStatsByWorkItem,
  WorkStatsHeatmap,
  WorkStatsOverview,
  WorkStatsTimeseries,
  ChapterDetail,
  ChapterStatus,
  ChapterSummary,
  CharacterAppearanceItem,
  CharacterRelationDTO,
  CreateRelationInput,
  UpdateRelationInput,
  SaveRelationLayoutInput,
  CharacterSummary,
  CommitOnboardingInput,
  CommitOnboardingResponse,
  ConsistencyIssueDTO,
  CreateCharacterInput,
  CreateEditorAITaskInput,
  CreateEditorAITaskResponse,
  CreateExportInput,
  CreateExportResponse,
  CreateForeshadowInput,
  CreateVolumeInput,
  CreateWorkInput,
  CreateWorldEntryInput,
  CursorPage,
  DashboardResponse,
  ErrorCode,
  ErrorResponse,
  ExportTaskDTO,
  ForeshadowSummary,
  IssueLevel,
  IssueScope,
  ListNotificationsResponse,
  MeResponse,
  NotificationDTO,
  OnboardingDraft,
  ProseMirrorDoc,
  RerunAITaskResponse,
  RunAnalyzeResponse,
  RunChapterCheckResponse,
  UpdateChapterInput,
  UpdateCharacterInput,
  UpdateForeshadowInput,
  UpdateIssueInput,
  UpdateOnboardingInput,
  UpdateUserSettingsInput,
  UpdateVolumeInput,
  UpdateWorkInput,
  UpdateWorldEntryInput,
  UserSettingsDTO,
  QuotaUsageResponse,
  TrashedWorkDTO,
  VolumeSummary,
  WorkDetail,
  WorkSummary,
  WorldEntrySummary,
  WriteContextDTO,
} from "@ai-novel/shared";

const BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export function apiBase(): string {
  return BASE_URL;
}

export class ApiError extends Error {
  readonly code: ErrorCode | "NETWORK_ERROR";
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(opts: {
    code: ErrorCode | "NETWORK_ERROR";
    message: string;
    status: number;
    details?: Record<string, unknown>;
  }) {
    super(opts.message);
    this.name = "ApiError";
    this.code = opts.code;
    this.status = opts.status;
    this.details = opts.details;
  }
}

/**
 * saas 模式的 access token 只有 15 分钟，过期后任何请求都会 401。
 * 这些路径自己就是鉴权入口，401 是业务语义（凭据错误 / 未登录），不能再触发续期，
 * 否则 refresh 自身 401 会无限递归。
 */
const NO_REFRESH_PATHS = ["/auth/refresh", "/auth/login", "/auth/register"];

/** 并发 401 只发一次 refresh，其余请求等同一个 promise */
let refreshInflight: Promise<boolean> | null = null;

function tryRefreshSession(): Promise<boolean> {
  refreshInflight ??= fetch(`${BASE_URL}/auth/refresh`, {
    method: "POST",
    credentials: "include",
  })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      refreshInflight = null;
    });
  return refreshInflight;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  init?: RequestInit,
  retriedAfterRefresh = false,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      credentials: "include",
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      ...init,
    });
  } catch (e) {
    throw new ApiError({
      code: "NETWORK_ERROR",
      message: e instanceof Error ? e.message : "Network error",
      status: 0,
    });
  }

  if (
    res.status === 401 &&
    !retriedAfterRefresh &&
    !NO_REFRESH_PATHS.some((p) => path.startsWith(p))
  ) {
    // 单机模式的 /auth/refresh 返回 503，ok=false，所以这里天然是 no-op
    if (await tryRefreshSession()) {
      return request<T>(method, path, body, init, true);
    }
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  const data = text ? safeParse(text) : undefined;

  if (!res.ok) {
    const err = (data as ErrorResponse | undefined)?.error;
    throw new ApiError({
      code: (err?.code as ErrorCode) ?? "INTERNAL_ERROR",
      message: err?.message ?? `Request failed (${res.status})`,
      status: res.status,
      details: err?.details,
    });
  }

  return data as T;
}

function safeParse(t: string): unknown {
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

export const api = {
  get: <T,>(path: string, init?: RequestInit) => request<T>("GET", path, undefined, init),
  post: <T,>(path: string, body?: unknown, init?: RequestInit) =>
    request<T>("POST", path, body, init),
  patch: <T,>(path: string, body?: unknown, init?: RequestInit) =>
    request<T>("PATCH", path, body, init),
  put: <T,>(path: string, body?: unknown, init?: RequestInit) =>
    request<T>("PUT", path, body, init),
  delete: <T,>(path: string, init?: RequestInit) =>
    request<T>("DELETE", path, undefined, init),
};

// ----- Typed endpoints（便于 IDE 跳转 + 类型推断） -----

export const apiAuth = {
  me: () => api.get<MeResponse>("/auth/me"),
  /** M6.1 注册 */
  register: (input: { email: string; password: string; displayName?: string }) =>
    api.post<{ id: string; email: string }>("/auth/register", input),
  /** M6.1 登录 */
  login: (input: { email: string; password: string; remember?: boolean }) =>
    api.post<{ user: MeResponse }>("/auth/login", input),
  /** M6.1 退出 */
  logout: () => api.post<void>("/auth/logout"),
  /** M6.1 刷新 access token（access 401 后调一次试图自动续期） */
  refresh: () => api.post<{ user: MeResponse }>("/auth/refresh"),
  /** 登录页据此决定「忘记密码」是表单还是说明 */
  capabilities: () => api.get<{ mode: "single" | "saas"; passwordReset: boolean }>("/auth/capabilities"),
  forgotPassword: (email: string) => api.post<{ ok: true }>("/auth/forgot-password", { email }),
  resetPassword: (token: string, password: string) =>
    api.post<{ ok: true }>("/auth/reset-password", { token, password }),
  /** 当前登录用户已绑定的第三方登录方式 */
  oauthAccounts: () =>
    api.get<{
      accounts: Array<{ provider: string; createdAt: string }>;
      hasPassword: boolean;
      enabledProviders: Array<"google" | "github">;
    }>("/auth/oauth/accounts"),
  /** 解绑指定第三方登录方式 */
  unbindOAuth: (provider: "google" | "github") =>
    api.delete<{ ok: true }>(`/auth/oauth/accounts/${provider}`),
};

export const apiWorks = {
  list: (params?: { status?: string; cursor?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.cursor) qs.set("cursor", params.cursor);
    if (params?.limit) qs.set("limit", String(params.limit));
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<CursorPage<WorkSummary>>(`/works${suffix}`);
  },
  detail: (id: string) => api.get<WorkDetail>(`/works/${id}`),
  create: (body: CreateWorkInput) => api.post<WorkSummary>("/works", body),
  update: (id: string, body: UpdateWorkInput) =>
    api.patch<WorkDetail>(`/works/${id}`, body),
  /** 软删（后端 deletedAt 置位，列表/搜索自动隐藏） */
  remove: (id: string) => api.delete<{ ok: true }>(`/works/${id}`),
  /** 从回收站恢复 */
  restore: (id: string) => api.post<WorkSummary>(`/works/${id}/restore`),
  /** 永久删除（仅回收站中的作品） */
  hardRemove: (id: string) => api.delete<{ ok: true }>(`/works/${id}?hard=true`),
};

export const apiChapters = {
  listByWork: (workId: string) =>
    api.get<{
      volumes: Array<{
        id: string;
        title: string;
        order: number;
        targetChapters: number | null;
      }>;
      chapters: ChapterSummary[];
    }>(`/works/${workId}/chapters`),
  detail: (id: string) => api.get<ChapterDetail>(`/chapters/${id}`),
  create: (
    workId: string,
    body: { volumeId?: string; title?: string; goal?: string; insertAfter?: string },
  ) => api.post<ChapterSummary>(`/works/${workId}/chapters`, body),
  update: (id: string, body: UpdateChapterInput) =>
    api.patch<ChapterSummary>(`/chapters/${id}`, body),
  remove: (id: string) => api.delete<{ ok: true }>(`/chapters/${id}`),
  restore: (id: string) =>
    api.post<ChapterSummary>(`/chapters/${id}/restore`),
  /** A.1.3 生成本章梗概（chapter_summary 任务） */
  summarize: (id: string) =>
    api.post<{ taskId: string; skipped: boolean }>(`/chapters/${id}/summarize`),
  /** C1.4 章节排序：同卷内上移/下移一位 */
  move: (id: string, direction: "up" | "down") =>
    api.post<{ moved: boolean }>(`/chapters/${id}/move`, { direction }),
  /** A.1.3 提取本章伏笔候选 */
  extractHooks: (id: string) =>
    api.post<{ taskId: string; skipped: boolean }>(
      `/chapters/${id}/extract-hooks`,
    ),
  /** AI 建议分场：返回候选，插不插由作者定 */
  suggestScenes: (id: string) =>
    api.post<{ taskId: string; skipped: boolean }>(
      `/chapters/${id}/suggest-scenes`,
    ),
  hardRemove: (id: string) =>
    api.delete<{ ok: true }>(`/chapters/${id}?hard=true`),
  // M3 §17.7
  patchSummary: (id: string, summary: string | null) =>
    api.patch<{ ok: true }>(`/chapters/${id}/summary`, { summary }),
  patchDigest: (id: string, digest: string | null) =>
    api.patch<{ ok: true }>(`/chapters/${id}/digest`, { digest }),
  generateDigest: (id: string) =>
    api.post<{ taskId: string; skipped: boolean }>(`/chapters/${id}/digest`),
};

/** 场景：小说的最小叙事单位，由正文里的 sceneBreak 节点派生 */
export const apiScenes = {
  listByChapter: (chapterId: string) =>
    api.get<SceneSummary[]>(`/chapters/${chapterId}/scenes`),
  listByWork: (workId: string) =>
    api.get<SceneSummary[]>(`/works/${workId}/scenes`),
  update: (id: string, body: UpdateSceneInput) =>
    api.patch<SceneSummary>(`/scenes/${id}`, body),
  /** 同章调序或整场搬到另一章；后端会重写两章正文并保住场景元信息 */
  move: (id: string, body: { targetChapterId: string; targetIndex: number }) =>
    api.post<{ movedTo: string; scenes: SceneSummary[] }>(
      `/scenes/${id}/move`,
      body,
    ),
};

/** 章节版本快照：AI 改写是破坏性的，覆盖前留一份 */
export const apiRevisions = {
  list: (chapterId: string) =>
    api.get<ChapterRevisionSummary[]>(`/chapters/${chapterId}/revisions`),
  create: (chapterId: string, body: CreateChapterRevisionInput = {}) =>
    api.post<{ revision: ChapterRevisionSummary; skipped: boolean }>(
      `/chapters/${chapterId}/revisions`,
      body,
    ),
  detail: (id: string) => api.get<ChapterRevisionDetail>(`/revisions/${id}`),
  restore: (id: string) =>
    api.post<RestoreChapterRevisionResponse>(`/revisions/${id}/restore`),
  remove: (id: string) => api.delete<{ ok: true }>(`/revisions/${id}`),
};

export const apiVolumes = {
  listByWork: (workId: string) =>
    api.get<VolumeSummary[]>(`/works/${workId}/volumes`),
  create: (workId: string, body: CreateVolumeInput) =>
    api.post<VolumeSummary>(`/works/${workId}/volumes`, body),
  update: (id: string, body: UpdateVolumeInput) =>
    api.patch<VolumeSummary>(`/volumes/${id}`, body),
  remove: (id: string) =>
    api.delete<{ ok: true; migratedChapters: number }>(`/volumes/${id}`),
  restore: (id: string) => api.post<VolumeSummary>(`/volumes/${id}/restore`),
};

export const apiDashboard = {
  get: () => api.get<DashboardResponse>("/dashboard"),
};

export const apiOnboarding = {
  create: () => api.post<OnboardingDraft>("/onboarding"),
  detail: (id: string) => api.get<OnboardingDraft>(`/onboarding/${id}`),
  update: (id: string, body: UpdateOnboardingInput) =>
    api.patch<OnboardingDraft>(`/onboarding/${id}`, body),
  remove: (id: string) => api.delete<void>(`/onboarding/${id}`),
  commit: (id: string, body: CommitOnboardingInput) =>
    api.post<CommitOnboardingResponse>(`/onboarding/${id}/commit`, body),
  generate: (id: string) =>
    api.post<{
      parentTaskId: string;
      childTaskIds: {
        titles: string;
        worldSeed: string;
        characterSeed: string;
        threeAct: string;
        chapter1Outline: string;
      };
    }>(`/onboarding/${id}/generate`),
  regenerateTitles: (id: string) =>
    api.post<{ taskId: string }>(`/onboarding/${id}/regenerate-titles`),
  generationStatus: (id: string) =>
    api.get<{
      generationStatus: "idle" | "running" | "succeeded" | "failed" | null;
      generationError: string | null;
      lastGeneratedAt: string | null;
      parentTaskId: string | null;
      children: Array<{
        taskId: string;
        type: string;
        status: string;
        progress: number;
      }>;
    }>(`/onboarding/${id}/generation`),
};

export const apiAiTasks = {
  cancel: (id: string) => api.delete<{ status: string }>(`/ai-tasks/${id}`),
  // M3.3
  context: (chapterId: string, cursorOffset?: number) =>
    api.get<WriteContextDTO>(
      `/chapters/${chapterId}/context${cursorOffset != null ? `?cursor=${cursorOffset}` : ""}`,
    ),
  createEditorTask: (workId: string, body: CreateEditorAITaskInput) =>
    api.post<CreateEditorAITaskResponse>(`/works/${workId}/ai-tasks`, body),
};

/** SSE 端点 URL（前端用 EventSource 直连） */
export const ssePathForOnboarding = (
  onboardingId: string,
  parentTaskId: string,
) =>
  `${BASE_URL}/onboarding/${onboardingId}/stream?taskId=${encodeURIComponent(parentTaskId)}`;

/** §17.6 单 task SSE URL */
export const ssePathForTask = (taskId: string) =>
  `${BASE_URL}/ai-tasks/${encodeURIComponent(taskId)}/stream`;

export const apiCharacters = {
  list: (workId: string) =>
    api.get<CharacterSummary[]>(`/works/${workId}/characters`),
  create: (workId: string, body: CreateCharacterInput) =>
    api.post<CharacterSummary>(`/works/${workId}/characters`, body),
  update: (id: string, body: UpdateCharacterInput) =>
    api.patch<CharacterSummary>(`/characters/${id}`, body),
  remove: (id: string) => api.delete<void>(`/characters/${id}`),
  /** C5.4 出场记录 */
  appearances: (id: string) =>
    api.get<CharacterAppearanceItem[]>(`/characters/${id}/appearances`),
};

/** C4.3-C4.5 人物关系（/compose 关系图） */
export const apiRelations = {
  list: (workId: string) =>
    api.get<CharacterRelationDTO[]>(`/works/${workId}/relations`),
  create: (workId: string, body: CreateRelationInput) =>
    api.post<CharacterRelationDTO>(`/works/${workId}/relations`, body),
  remove: (id: string) => api.delete<void>(`/relations/${id}`),
  update: (id: string, body: UpdateRelationInput) =>
    api.patch<CharacterRelationDTO>(`/relations/${id}`, body),
  saveLayout: (workId: string, body: SaveRelationLayoutInput) =>
    api.put<{ updated: number }>(`/works/${workId}/relation-layout`, body),
};

export const apiWorldEntries = {
  list: (workId: string) =>
    api.get<WorldEntrySummary[]>(`/works/${workId}/world-entries`),
  create: (workId: string, body: CreateWorldEntryInput) =>
    api.post<WorldEntrySummary>(`/works/${workId}/world-entries`, body),
  update: (id: string, body: UpdateWorldEntryInput) =>
    api.patch<WorldEntrySummary>(`/world-entries/${id}`, body),
  remove: (id: string) => api.delete<void>(`/world-entries/${id}`),
};

export const apiForeshadows = {
  list: (workId: string) =>
    api.get<ForeshadowSummary[]>(`/works/${workId}/foreshadows`),
  create: (workId: string, body: CreateForeshadowInput) =>
    api.post<ForeshadowSummary>(`/works/${workId}/foreshadows`, body),
  update: (id: string, body: UpdateForeshadowInput) =>
    api.patch<ForeshadowSummary>(`/foreshadows/${id}`, body),
  remove: (id: string) => api.delete<void>(`/foreshadows/${id}`),
};

// ===========================================================================
// M4 §18.8 体检 / Issues / Reports
// ===========================================================================

export const apiAnalyze = {
  runChapterCheck: (chapterId: string) =>
    api.post<RunChapterCheckResponse>(`/chapters/${chapterId}/check`),
  runAnalyzeFull: (workId: string) =>
    api.post<RunAnalyzeResponse>(`/works/${workId}/analyze`),
};

/** 改动影响：想改一处，看全书哪里要跟着改 */
export const apiImpact = {
  create: (workId: string, body: CreateImpactInput) =>
    api.post<{ id: string }>(`/works/${workId}/impact`, body),
  list: (workId: string) => api.get<ImpactRunSummary[]>(`/works/${workId}/impact`),
  detail: (id: string) => api.get<ImpactRunDetail>(`/impact/${id}`),
  feedback: (id: string, body: UpdateImpactFeedbackInput) =>
    api.patch<ImpactRunDetail>(`/impact/${id}/feedback`, body),
  paragraphs: (chapterId: string) =>
    api.get<{ paragraphs: string[] }>(`/chapters/${chapterId}/paragraphs`),
  importManuscript: (body: ImportManuscriptInput) =>
    api.post<ImportManuscriptResult>("/works/import-manuscript", body),
};

export const apiIssues = {
  listByWork: (
    workId: string,
    q: {
      level?: IssueLevel;
      scope?: IssueScope;
      resolved?: boolean;
      chapterId?: string;
      scopeId?: string;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    if (q.level) qs.set("level", q.level);
    if (q.scope) qs.set("scope", q.scope);
    if (q.resolved !== undefined) qs.set("resolved", String(q.resolved));
    if (q.chapterId) qs.set("chapterId", q.chapterId);
    if (q.scopeId) qs.set("scopeId", q.scopeId);
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<ConsistencyIssueDTO[]>(`/works/${workId}/issues${suffix}`);
  },
  update: (id: string, body: UpdateIssueInput) =>
    api.patch<ConsistencyIssueDTO>(`/issues/${id}`, body),
};

export const apiReports = {
  latest: (workId: string) =>
    api.get<AnalysisReportDTO | null>(`/works/${workId}/reports/latest`),
  detail: (workId: string, id: string) =>
    api.get<AnalysisReportDTO>(`/works/${workId}/reports/${id}`),
};

// ===== M5 ====================================================================

export const apiExports = {
  create: (workId: string, body: CreateExportInput) =>
    api.post<CreateExportResponse>(`/works/${workId}/exports`, body),
  get: (id: string) => api.get<ExportTaskDTO>(`/exports/${id}`),
  listByWork: (workId: string, limit = 20) =>
    api.get<ExportTaskDTO[]>(`/works/${workId}/exports?limit=${limit}`),
  /** 直接给浏览器下载用的 URL；浏览器会自动 GET 它 */
  downloadHref: (id: string) => `${apiBase()}/exports/${id}/download`,
};

export const apiNotifications = {
  list: (params?: { cursor?: string; category?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.cursor) qs.set("cursor", params.cursor);
    if (params?.category) qs.set("category", params.category);
    if (params?.limit) qs.set("limit", String(params.limit));
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<ListNotificationsResponse>(`/notifications${suffix}`);
  },
  read: (id: string) => api.post<NotificationDTO>(`/notifications/${id}/read`),
  readAll: () => api.post<{ updated: number }>("/notifications/read-all"),
};

export const apiSettings = {
  get: () => api.get<UserSettingsDTO>("/settings"),
  update: (body: UpdateUserSettingsInput) =>
    api.patch<UserSettingsDTO>("/settings", body),
};

// 回收站
export interface TrashedChapter extends ChapterSummary {
  deletedAt: string;
  workTitle: string;
}
export const apiTrash = {
  listChapters: () => api.get<TrashedChapter[]>("/trash/chapters"),
  listWorks: () => api.get<TrashedWorkDTO[]>("/trash/works"),
};

// M6.3 配额
export const apiQuota = {
  /** 今日 / 本月用量 + plan 上限 */
  usage: () => api.get<QuotaUsageResponse>("/quota/usage"),
};

// ===========================================================================
// M7.1.4 跨作品世界观 + WorldTemplate
// ===========================================================================
export const apiCrossWorld = {
  listEntries: (q: CrossWorkWorldEntryQuery = {}) => {
    const qs = new URLSearchParams();
    if (q.workId) qs.set("workId", q.workId);
    if (q.category) qs.set("category", q.category);
    if (q.flag) qs.set("flag", q.flag);
    if (q.q) qs.set("q", q.q);
    if (q.cursor) qs.set("cursor", q.cursor);
    if (q.limit) qs.set("limit", String(q.limit));
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<CursorPage<CrossWorkWorldEntryItem>>(
      `/users/me/world-entries${suffix}`,
    );
  },
};

export const apiWorldTemplates = {
  list: () => api.get<WorldTemplateDTO[]>("/world-templates"),
  create: (body: CreateWorldTemplateInput) =>
    api.post<WorldTemplateDTO>("/world-templates", body),
  update: (id: string, body: UpdateWorldTemplateInput) =>
    api.patch<WorldTemplateDTO>(`/world-templates/${id}`, body),
  remove: (id: string) =>
    api.delete<{ ok: true }>(`/world-templates/${id}`),
  apply: (id: string, body: ApplyWorldTemplateInput) =>
    api.post<ApplyWorldTemplateResponse>(
      `/world-templates/${id}/apply`,
      body,
    ),
};

// ===========================================================================
// M7.1.3 跨作品角色（人物库）
// ===========================================================================
export const apiCrossCharacters = {
  list: (q: CrossWorkCharacterQuery = {}) => {
    const qs = new URLSearchParams();
    if (q.workId) qs.set("workId", q.workId);
    if (q.roleType) qs.set("roleType", q.roleType);
    if (q.q) qs.set("q", q.q);
    if (q.cursor) qs.set("cursor", q.cursor);
    if (q.limit) qs.set("limit", String(q.limit));
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<CursorPage<CrossWorkCharacterItem>>(
      `/users/me/characters${suffix}`,
    );
  },
  compare: (ids: string[]) =>
    api.get<CrossWorkCharacterItem[]>(
      `/users/me/characters/compare?ids=${ids.join(",")}`,
    ),
  clone: (id: string, body: CloneCharacterInput) =>
    api.post<{ id: string }>(`/characters/${id}/clone`, body),
};

// ===========================================================================
// M7.1.2 作品数据（跨作品 stats）
// ===========================================================================
export const apiWorkStats = {
  overview: () => api.get<WorkStatsOverview>("/users/me/stats/overview"),
  timeseries: (q: {
    metric?: "words" | "cost" | "aiCalls" | "minutes";
    period?: "day" | "week" | "month";
    since?: string;
    until?: string;
  } = {}) => {
    const qs = new URLSearchParams();
    if (q.metric) qs.set("metric", q.metric);
    if (q.period) qs.set("period", q.period);
    if (q.since) qs.set("since", q.since);
    if (q.until) qs.set("until", q.until);
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<WorkStatsTimeseries>(
      `/users/me/stats/timeseries${suffix}`,
    );
  },
  heatmap: (weeks = 12) =>
    api.get<WorkStatsHeatmap>(`/users/me/stats/heatmap?weeks=${weeks}`),
  byWork: () => api.get<WorkStatsByWorkItem[]>("/users/me/stats/by-work"),
  aiBreakdown: (q: { since?: string; until?: string } = {}) => {
    const qs = new URLSearchParams();
    if (q.since) qs.set("since", q.since);
    if (q.until) qs.set("until", q.until);
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<WorkStatsAiBreakdown>(
      `/users/me/stats/ai-breakdown${suffix}`,
    );
  },
};

// ===========================================================================
// M7.1.1 AI 写作记录（跨作品历史）
// ===========================================================================
export const apiAiHistory = {
  list: (q: AITaskHistoryQuery = {}) => {
    const qs = new URLSearchParams();
    if (q.category) qs.set("category", q.category);
    if (q.type) qs.set("type", q.type);
    if (q.status) qs.set("status", q.status);
    if (q.workId) qs.set("workId", q.workId);
    if (q.since) qs.set("since", q.since);
    if (q.until) qs.set("until", q.until);
    if (q.parentOnly) qs.set("parentOnly", "true");
    if (q.includeHidden) qs.set("includeHidden", "true");
    if (q.cursor) qs.set("cursor", q.cursor);
    if (q.limit) qs.set("limit", String(q.limit));
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<CursorPage<AITaskHistoryItem>>(
      `/users/me/ai-tasks${suffix}`,
    );
  },
  stats: () => api.get<AITaskHistoryStats>("/users/me/ai-tasks/stats"),
  detail: (id: string) =>
    api.get<AITaskHistoryDetail>(`/users/me/ai-tasks/${id}`),
  rerun: (id: string) =>
    api.post<RerunAITaskResponse>(`/ai-tasks/${id}/rerun`),
  hide: (id: string) => api.post<{ hidden: boolean }>(`/ai-tasks/${id}/hide`),
};

// ===========================================================================
// M7.2.1 灵感库
// ===========================================================================
export const apiInspirations = {
  list: (q: InspirationListQuery = {}) => {
    const qs = new URLSearchParams();
    if (q.kind) qs.set("kind", q.kind);
    if (q.workId) qs.set("workId", q.workId);
    if (q.pinnedOnly) qs.set("pinnedOnly", "true");
    if (q.status) qs.set("status", q.status);
    if (q.q) qs.set("q", q.q);
    if (q.cursor) qs.set("cursor", q.cursor);
    if (q.limit) qs.set("limit", String(q.limit));
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<InspirationListResponse>(`/inspirations${suffix}`);
  },
  /** C.1 插入正文后标记已用 */
  markUsed: (id: string, chapterId: string) =>
    api.post<InspirationItemDTO>(`/inspirations/${id}/mark-used`, {
      chapterId,
    }),
  create: (body: CreateInspirationInput) =>
    api.post<InspirationItemDTO>("/inspirations", body),
  update: (id: string, body: UpdateInspirationInput) =>
    api.patch<InspirationItemDTO>(`/inspirations/${id}`, body),
  remove: (id: string) =>
    api.delete<{ ok: true }>(`/inspirations/${id}`),
};

// ===========================================================================
// M7.2.2 素材库
// ===========================================================================
export const apiMaterials = {
  list: (q: MaterialListQuery = {}) => {
    const qs = new URLSearchParams();
    if (q.kind) qs.set("kind", q.kind);
    if (q.workId) qs.set("workId", q.workId);
    if (q.pinnedOnly) qs.set("pinnedOnly", "true");
    if (q.q) qs.set("q", q.q);
    if (q.cursor) qs.set("cursor", q.cursor);
    if (q.limit) qs.set("limit", String(q.limit));
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return api.get<MaterialListResponse>(`/materials${suffix}`);
  },
  create: (body: CreateMaterialInput) =>
    api.post<MaterialItemDTO>("/materials", body),
  update: (id: string, body: UpdateMaterialInput) =>
    api.patch<MaterialItemDTO>(`/materials/${id}`, body),
  remove: (id: string) =>
    api.delete<{ ok: true }>(`/materials/${id}`),
};

/** M7.5 ⌘K 全局搜索 */
export const apiSearch = {
  query: (q: string) =>
    api.get<GlobalSearchResponse>(`/search?q=${encodeURIComponent(q)}`),
};

/** §M7.3 工作台 4 卡：同步执行 LLM 工具，10-30s 出结果 */
/** 全量备份。export 走浏览器直链下载（apiBase()/backup/export），这里只有导入 */
export const apiBackup = {
  /** 直接发文件原文：几十 MB 的备份没必要先 parse 再 stringify 一遍 */
  importText: (jsonText: string) =>
    api.post<BackupImportResult>("/backup/import", undefined, {
      method: "POST",
      body: jsonText,
      headers: { "Content-Type": "application/json" },
    }),
};

export const apiTools = {
  coreSuggest: (body: ToolCoreSuggestInput) =>
    api.post<ToolRunResponse<ToolCoreSuggestOutput>>("/tools/core_suggest", body),
  inspireSeeds: (body: ToolInspireSeedsInput) =>
    api.post<ToolRunResponse<ToolInspireSeedsOutput>>(
      "/tools/inspire_seeds",
      body,
    ),
  outlineGen: (body: ToolOutlineGenInput) =>
    api.post<ToolRunResponse<ToolOutlineGenOutput>>("/tools/outline_gen", body),
  worldBatch: (body: ToolWorldBatchInput) =>
    api.post<ToolRunResponse<ToolWorldBatchOutput>>("/tools/world_batch", body),
  characterBatch: (body: ToolCharacterBatchInput) =>
    api.post<ToolRunResponse<ToolCharacterBatchOutput>>(
      "/tools/character_batch",
      body,
    ),
  /** 通用 fallback，方便统一封装 useToolRun hook */
  run: <T>(kind: ToolKind, body: object) =>
    api.post<ToolRunResponse<T>>(`/tools/${kind}`, body),
};

// 重新导出类型（让外面只 import "@/lib/api" 就够了）
export type {
  AITaskHistoryDetail,
  AITaskHistoryItem,
  AITaskHistoryQuery,
  AITaskHistoryStats,
  AITaskStatus,
  AnalysisMetric,
  CrossWorkCharacterItem,
  CrossWorkCharacterQuery,
  CrossWorkWorldEntryItem,
  CrossWorkWorldEntryQuery,
  CloneCharacterInput,
  CreateInspirationInput,
  CreateMaterialInput,
  CreateWorldTemplateInput,
  GlobalSearchResponse,
  SearchWorkHit,
  SearchChapterHit,
  SearchCharacterHit,
  SearchWorldEntryHit,
  InspirationItemDTO,
  InspirationKind,
  InspirationListQuery,
  InspirationListResponse,
  InspirationSource,
  MaterialItemDTO,
  MaterialKind,
  MaterialListQuery,
  MaterialListResponse,
  UpdateInspirationInput,
  UpdateMaterialInput,
  UpdateWorldTemplateInput,
  ToolCharacterBatchInput,
  ToolCharacterBatchOutput,
  ToolCoreSuggestInput,
  ToolCoreSuggestOutput,
  ToolInspireSeedsInput,
  ToolInspireSeedsOutput,
  ToolKind,
  ToolOutlineGenInput,
  ToolOutlineGenOutput,
  ToolRunResponse,
  ToolWorldBatchInput,
  ToolWorldBatchOutput,
  WorldTemplateDTO,
  WorkStatsAiBreakdown,
  WorkStatsByWorkItem,
  WorkStatsHeatmap,
  WorkStatsOverview,
  WorkStatsTimeseries,
  WorkStatsTimeseriesPoint,
  AnalysisReportDTO,
  AnalysisReportPayload,
  ChapterDetail,
  ChapterStatus,
  ChapterSummary,
  CharacterAppearanceItem,
  CharacterRelationDTO,
  CreateRelationInput,
  UpdateRelationInput,
  SaveRelationLayoutInput,
  CharacterSummary,
  CommitOnboardingInput,
  ConsistencyIssueDTO,
  CreateEditorAITaskInput,
  CreateEditorAITaskResponse,
  CreateExportInput,
  CreateExportResponse,
  CursorPage,
  DashboardResponse,
  ExportFormat,
  ExportScope,
  ExportStatus,
  ExportTaskDTO,
  ForeshadowSummary,
  IssueCategory,
  IssueLevel,
  IssueScope,
  ListNotificationsResponse,
  MeResponse,
  NotificationCategory,
  NotificationDTO,
  OnboardingDraft,
  ProseMirrorDoc,
  RunAnalyzeResponse,
  RunChapterCheckResponse,
  SceneSplitProposal,
  SceneSummary,
  SuggestScenesOutput,
  UpdateSceneInput,
  UpdateChapterInput,
  UpdateIssueInput,
  UpdateOnboardingInput,
  UpdateUserSettingsInput,
  UpdateWorkInput,
  UserSettingsDTO,
  QuotaUsageResponse,
  AICategory,
  VolumeSummary,
  CreateVolumeInput,
  UpdateVolumeInput,
  WorkDetail,
  WorkSummary,
  WorldEntrySummary,
  WriteContextDTO,
} from "@ai-novel/shared";
