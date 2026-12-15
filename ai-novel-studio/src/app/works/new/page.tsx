"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  IconLogo,
  IconClose,
  IconArrowRight,
  IconArrowLeft,
  IconRefresh,
  IconCheck,
  IconCheckCircle,
  IconChevronDown,
  IconChevronRight,
  IconSparkle,
  IconWand,
  IconFeather,
  IconAlertTriangle,
  IconInfo,
} from "@/components/icons";
import {
  oneLinerSuggestions,
  genreOptions,
  labelPool,
  styleOptions,
} from "@/data/mock";
import {
  apiAiTasks,
  apiOnboarding,
  apiTools,
  ssePathForOnboarding,
  type UpdateOnboardingInput,
} from "@/lib/api";
import { errorCodeOf, formatApiError } from "@/lib/format-error";
import { isComposingEnter } from "@/lib/ime";
import { Checkbox } from "@/components/ui/checkbox";
import type {
  SSEEvent,
  AITaskType,
  CommitOnboardingInput,
  OnboardingCharacterDraft,
  OnboardingOutlineDraft,
  OnboardingRuleDraft,
} from "@ai-novel/shared";

const ONBOARDING_DRAFT_KEY = "ai-novel:onboarding-id";
/** 用户选定的书名后端没有字段可存（UpdateOnboardingDto 无 title），只能落在本地 */
const ONBOARDING_TITLE_KEY = "ai-novel:onboarding-title";
/** 多标签页编辑权：最后一个宣告所有权的标签页负责写入，其余让出 */
const ONBOARDING_OWNER_KEY = "ai-novel:onboarding-owner";

/** 与后端 `onboarding.service.startGenerate` 的门槛保持一致，否则报错要等到第 4 步才出现 */
const ONE_LINER_MIN = 10;
/** 与 `UpdateOnboardingDto` 的 @MaxLength 对齐：超一个字整份 PATCH 就 400，后续保存全部失效 */
const ONE_LINER_MAX = 100;
const CORE_FIELD_MAX = 500;

// 隐私模式 / 禁用站点存储时 localStorage 会直接抛，不能让它掀翻整个恢复流程
const ls = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* 降级为纯内存：本次流程仍完整，只是刷新后无法恢复 */
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* 同上 */
    }
  },
};

const draftStorage = {
  read: () => ls.get(ONBOARDING_DRAFT_KEY),
  write: (id: string) => ls.set(ONBOARDING_DRAFT_KEY, id),
  clear() {
    ls.remove(ONBOARDING_DRAFT_KEY);
    ls.remove(ONBOARDING_TITLE_KEY);
    ls.remove(ONBOARDING_OWNER_KEY);
  },
  /** 书名与 draftId 绑定存储，避免上一份草稿的书名串到新草稿上 */
  readTitle(draftId: string): string | null {
    const raw = ls.get(ONBOARDING_TITLE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { id?: string; title?: string };
      return parsed.id === draftId ? (parsed.title ?? null) : null;
    } catch {
      return null;
    }
  },
  writeTitle(draftId: string, title: string) {
    ls.set(ONBOARDING_TITLE_KEY, JSON.stringify({ id: draftId, title }));
  },
  claimOwnership(draftId: string, tabId: string) {
    ls.set(ONBOARDING_OWNER_KEY, JSON.stringify({ draftId, tabId }));
  },
};

/** 顶部错误条的内容。`action` 给用户一条就地补救的出路，而不是只报告失败 */
interface WizardError {
  text: string;
  action?: { label: string; run: () => void };
  /**
   * 标记来源：保存类错误在下次保存成功时自动清掉；
   * 生成类错误只保留最先到的那条——子任务的失败原因比父任务的
   * "child task xxx failed" 具体得多，不能被后到的父任务终态盖掉。
   */
  kind?: "save" | "generation";
}

/**
 * 只覆盖引导页特有的话术。`formatApiError` 不知道这里存在"跳过 AI 直接创建"
 * 这条出路，也不知道草稿可以重建，所以这几条要在本地改写；其余错误码全部交给它。
 */
const WIZARD_HINT: Record<string, string> = {
  QUOTA_EXCEEDED: "今日 AI 额度已用完。可以跳过 AI 直接创建作品，明天再让 AI 补设定。",
  ONBOARDING_ALREADY_GENERATING: "上一次生成还没结束，稍等片刻再试，或直接跳过 AI 创建作品。",
  ONBOARDING_ALREADY_COMMITTED: "这份草稿已经创建过作品了，请回工作台查看。",
  ONBOARDING_NOT_FOUND: "草稿已失效，请重新创建一份。",
};

function describeError(e: unknown, fallback: string): WizardError {
  const code = errorCodeOf(e);
  const hint = code ? WIZARD_HINT[code] : undefined;
  return { text: hint ?? formatApiError(e, { fallback }) };
}

const steps = [
  { id: 1, label: "一句话故事" },
  { id: 2, label: "核心设定" },
  { id: 3, label: "类型与风格" },
  { id: 4, label: "AI生成初始设定" },
  { id: 5, label: "完成创建" },
];

interface WizardState {
  oneLiner: string;
  desire: string;
  obstacle: string;
  flaw: string;
  conflict: string;
  cost: string;
  genre: string;
  labels: string[];
  style: string;
  title: string;
}

const initialState: WizardState = {
  oneLiner: "",
  desire: "",
  obstacle: "",
  flaw: "",
  conflict: "",
  cost: "",
  // 不预选题材：之前默认「玄幻」，写民国悬疑的作者一不留神就带着玄幻进了 AI 生成
  genre: "",
  labels: [],
  style: "classic",
  title: "",
};

// 5 个生成项的状态机
type GenItemKey =
  | "titles"
  | "chapter1Outline"
  | "worldSeed"
  | "characterSeed"
  | "threeAct";

/** `queued` 与 `running` 分开：编排是 titles 并行 + 其余四项串行链，同时最多两项真在跑 */
type GenItemStatus = "idle" | "queued" | "running" | "done" | "error";

interface GenState {
  titles: GenItemStatus;
  chapter1Outline: GenItemStatus;
  worldSeed: GenItemStatus;
  characterSeed: GenItemStatus;
  threeAct: GenItemStatus;
  parentDone: boolean;
  generatedTitles?: string[];
  errorMessage?: string;
  /** 来自 worker 的 parent_progress 事件；SSE 断线降级时由子任务状态推算 */
  progress?: { done: number; total: number };
}

const INITIAL_GEN_STATE: GenState = {
  titles: "idle",
  chapter1Outline: "idle",
  worldSeed: "idle",
  characterSeed: "idle",
  threeAct: "idle",
  parentDone: false,
};

const TYPE_TO_KEY: Record<string, GenItemKey> = {
  onboard_titles: "titles",
  onboard_chapter1_outline: "chapter1Outline",
  onboard_world_seed: "worldSeed",
  onboard_character_seed: "characterSeed",
  onboard_three_act: "threeAct",
};

const GEN_ITEM_LABEL: Record<GenItemKey, string> = {
  titles: "作品标题候选",
  chapter1Outline: "首章梗概",
  worldSeed: "初始世界规则",
  characterSeed: "主要角色卡",
  threeAct: "三幕大纲骨架",
};

// SSE 断线降级参数。EventSource 原生会自动重连，所以第一次 error 不该直接放弃；
// 连续多次失败才认为这条链路不可用，转成轮询。轮询必须有 deadline，
// 否则后端异常时页面会无限空转。
const SSE_MAX_CONSECUTIVE_ERRORS = 3;
const GEN_POLL_INTERVAL_MS = 3000;
const GEN_POLL_DEADLINE_MS = 180_000;

/**
 * 把子任务状态映射到 5 张卡。
 * children 按 createdAt 倒序返回，重跑过的草稿会同时含新旧两轮，
 * 所以每个 type 只认第一条（最新那次），否则旧轮次会覆盖新轮次。
 */
function applyChildStatuses(
  children: Array<{ type: string; status: string }>,
): Record<GenItemKey, GenItemStatus> {
  const next: Record<GenItemKey, GenItemStatus> = {
    titles: "idle",
    chapter1Outline: "idle",
    worldSeed: "idle",
    characterSeed: "idle",
    threeAct: "idle",
  };
  const seen = new Set<GenItemKey>();
  for (const c of children) {
    const key = TYPE_TO_KEY[c.type];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (c.status === "succeeded") next[key] = "done";
    else if (c.status === "failed") next[key] = "error";
    else if (c.status === "running") next[key] = "running";
    else if (c.status === "pending") next[key] = "queued";
  }
  return next;
}

const GEN_ITEM_TOTAL = 5;

/** SSE 断线走轮询时后端不再推 parent_progress，只能按子任务状态自己算 */
function progressOf(map: Record<GenItemKey, GenItemStatus>) {
  const done = Object.values(map).filter((s) => s === "done").length;
  return { done, total: GEN_ITEM_TOTAL };
}

type GenerationSnapshot = Awaited<
  ReturnType<typeof apiOnboarding.generationStatus>
>;

/** 空白草稿（刚建就关掉）不值得提示"已恢复"，那只会让人以为系统记错了 */
function hasContent(draft: {
  oneLiner: string | null;
  desire: string | null;
  obstacle: string | null;
  flaw: string | null;
  conflict: string | null;
  cost: string | null;
  labels: string[];
  step: number;
}): boolean {
  return Boolean(
    draft.oneLiner?.trim() ||
      draft.desire?.trim() ||
      draft.obstacle?.trim() ||
      draft.flaw?.trim() ||
      draft.conflict?.trim() ||
      draft.cost?.trim() ||
      draft.labels.length > 0 ||
      draft.step > 1,
  );
}

/** Step 5「即将创建」清单的数据源 */
interface GeneratedPreview {
  chars: OnboardingCharacterDraft[];
  rules: OnboardingRuleDraft[];
  outline: OnboardingOutlineDraft | null;
  summary: string | null;
}

export default function NewWorkPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [state, setState] = useState<WizardState>(initialState);
  const [generating, setGenerating] = useState(false);
  const [genState, setGenState] = useState<GenState>(INITIAL_GEN_STATE);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<WizardError | null>(null);
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "failed"
  >("idle");
  /** 用户主动放弃 AI 生成（Step 4 跳过），Step 5 的文案要如实反映 */
  const [aiSkipped, setAiSkipped] = useState(false);
  /** 自增即重跑一次防抖保存，用于「草稿未保存」的重试 */
  const [saveTick, setSaveTick] = useState(0);
  /** 首次拉草稿期间不渲染表单，避免用户对着空输入框敲字然后被恢复的内容覆盖 */
  const [bootstrapping, setBootstrapping] = useState(true);
  /** 这一份草稿是从上次未完成的会话里恢复的，需要明确告诉用户 */
  const [restored, setRestored] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  /** 另一个标签页接管了同一份草稿，本页停止写入（横幅文案与此严格一致） */
  const [suspended, setSuspended] = useState(false);
  const [parentTaskId, setParentTaskId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const update = (patch: Partial<WizardState>) =>
    setState((s) => ({ ...s, ...patch }));

  /** 卸载后不能再建 EventSource / 定时器，否则这条连接没人负责关 */
  const mountedRef = useRef(true);
  /** 延时回调里判断"还在生成吗"用，避免在 setState updater 里做副作用 */
  const generatingRef = useRef(false);
  useEffect(() => {
    generatingRef.current = generating;
  }, [generating]);
  const tabIdRef = useRef<string>("");
  if (!tabIdRef.current) tabIdRef.current = Math.random().toString(36).slice(2);

  // 必须声明在其它 effect 之前：StrictMode 重挂时 effect 按声明顺序执行，
  // 晚于恢复流程复位 mountedRef 会让那一遍恢复以为自己已经被卸载
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      closeStream();
    };
    // closeStream 只操作 ref，任何一次渲染里的实例行为都一样
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 建草稿失败时 draftId 恒为 null，生成与提交都无从下手，所以必须能重试
  const createDraft = useCallback(async function create(): Promise<string | null> {
    try {
      const draft = await apiOnboarding.create();
      if (!mountedRef.current) return draft.id;
      setDraftId(draft.id);
      draftStorage.write(draft.id);
      draftStorage.claimOwnership(draft.id, tabIdRef.current);
      setError(null);
      return draft.id;
    } catch (e) {
      if (!mountedRef.current) return null;
      setError({
        ...describeError(e, "创建草稿失败"),
        action: { label: "重试", run: () => void create() },
      });
      return null;
    }
  }, []);

  // 1) 进入页面：恢复 localStorage 草稿，或新建。
  // `alive` 是这一次 effect 自己的取消令牌（StrictMode 会跑两遍，
  // 没有它第一遍也会走到 createDraft，凭空多出一份没人引用的草稿）
  useEffect(() => {
    let alive = true;
    const restore = async () => {
      const saved = draftStorage.read();
      try {
        if (saved) {
          const draft = await apiOnboarding.detail(saved);
          if (!alive) return;
          if (draft.committedAt) {
            // 已经提交过 → 视为新一轮
            draftStorage.clear();
          } else {
            setDraftId(draft.id);
            draftStorage.claimOwnership(draft.id, tabIdRef.current);
            setState((s) => ({
              ...s,
              oneLiner: draft.oneLiner ?? "",
              desire: draft.desire ?? "",
              obstacle: draft.obstacle ?? "",
              flaw: draft.flaw ?? "",
              conflict: draft.conflict ?? "",
              cost: draft.cost ?? "",
              genre: draft.genre ?? s.genre,
              labels: draft.labels ?? [],
              style: draft.style ?? s.style,
              // 用户在 Step 5 敲的书名后端存不了，只能从本地取；没有才回退到候选
              title:
                draftStorage.readTitle(draft.id) ??
                draft.generatedTitles[0] ??
                "",
            }));
            setStep(Math.max(1, Math.min(5, draft.step)));
            setRestored(hasContent(draft));
            setBootstrapping(false);
            // 刷新后恢复 Step 4 生成状态：running 重连 SSE / succeeded 直接显完成 / failed 显错
            await restoreGenerationView(draft.id, draft);
            return;
          }
        }
      } catch {
        // 草稿失效或网络错误 → 重新创建
        draftStorage.clear();
      }
      if (!alive) return;
      await createDraft();
      if (alive) setBootstrapping(false);
    };
    void restore();
    return () => {
      alive = false;
    };
  }, [createDraft]);

  // 多标签页：谁最后打开谁负责写入。收到别的标签页的 claim 就让出，
  // 否则两边各自 800ms 全量 PATCH，后写的会把先写的整个盖掉。
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== ONBOARDING_OWNER_KEY || !e.newValue) return;
      try {
        const owner = JSON.parse(e.newValue) as {
          draftId?: string;
          tabId?: string;
        };
        if (!draftId || owner.draftId !== draftId) return;
        setSuspended(owner.tabId !== tabIdRef.current);
      } catch {
        /* 别的功能写坏了这个 key，不影响本页 */
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [draftId]);

  const takeOverEditing = () => {
    if (!draftId) return;
    draftStorage.claimOwnership(draftId, tabIdRef.current);
    setSuspended(false);
    setSaveTick((t) => t + 1);
  };

  // 2) 持续保存（防抖 800ms）
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!draftId || suspended) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const body: UpdateOnboardingInput = {
        step,
        oneLiner: state.oneLiner || null,
        desire: state.desire || null,
        obstacle: state.obstacle || null,
        flaw: state.flaw || null,
        conflict: state.conflict || null,
        cost: state.cost || null,
        genre: state.genre || null,
        labels: state.labels,
        style: state.style || null,
      };
      setSaveState("saving");
      apiOnboarding
        .update(draftId, body)
        .then(() => {
          setSaveState("saved");
          setError((cur) => (cur?.kind === "save" ? null : cur));
        })
        .catch((e) => {
          // 一个字段超长会让整份 PATCH 恒 400，"下次再 PATCH 即可"并不成立：
          // 用户之后所有输入都不会落库，所以必须报出来并给重试。
          setSaveState("failed");
          setError({
            ...describeError(e, "草稿未能保存"),
            kind: "save",
            action: {
              label: "重试保存",
              run: () => {
                setError(null);
                setSaveTick((t) => t + 1);
              },
            },
          });
        });
    }, 800);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [draftId, step, state, saveTick, suspended]);

  // 书名后端无字段可存，单独落本地，刷新后不至于退回第 1 个候选
  useEffect(() => {
    if (!draftId || suspended) return;
    draftStorage.writeTitle(draftId, state.title);
  }, [draftId, state.title, suspended]);

  // ----- M2 SSE：启动 onboarding 生成并订阅事件 -----
  const eventSourceRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sseErrorsRef = useRef(0);

  const stopPolling = () => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  // 同时收掉 SSE 与轮询：所有"这一轮生成结束了"的出口（收尾 / 跳过 / 重订阅 / 卸载）都走这里
  const closeStream = () => {
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
    stopPolling();
  };

  /**
   * 向后端拉一次权威状态并同步 5 张卡；已到终态就顺手收尾。
   * SSE 断线恢复、轮询、刷新恢复三条路径共用它，避免各写一份导致状态还原口径不一致。
   */
  const syncGenerationFromServer = async (
    id: string,
  ): Promise<{ snapshot: GenerationSnapshot; settled: boolean }> => {
    const snapshot = await apiOnboarding.generationStatus(id);
    const statuses = applyChildStatuses(snapshot.children);
    setParentTaskId(snapshot.parentTaskId);
    setGenState((s) => ({ ...s, ...statuses, progress: progressOf(statuses) }));
    if (snapshot.generationStatus === "succeeded") {
      // generationStatus 不带标题，终态时补一次 detail 供 Step 5 预填
      const titles = await apiOnboarding
        .detail(id)
        .then((d) => d.generatedTitles)
        .catch(() => [] as string[]);
      finishGenerate(titles, null);
      return { snapshot, settled: true };
    }
    if (snapshot.generationStatus === "failed") {
      finishGenerate([], snapshot.generationError ?? "生成失败");
      return { snapshot, settled: true };
    }
    return { snapshot, settled: false };
  };

  /** SSE 不可用时的降级通道：定时拉状态，直到终态或超过 deadline */
  const startPolling = (id: string) => {
    stopPolling();
    if (!mountedRef.current) return;
    const deadline = Date.now() + GEN_POLL_DEADLINE_MS;
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      if (Date.now() > deadline) {
        stopPolling();
        setGenerating(false);
        setError({
          text: "长时间没有收到生成结果，后台可能仍在继续。",
          action: { label: "重新连接", run: () => void resumeGeneration(id) },
        });
        return;
      }
      inFlight = true;
      try {
        const { settled } = await syncGenerationFromServer(id);
        if (settled) stopPolling();
      } catch {
        // 单次轮询失败不致命，等下一拍；deadline 兜底
      } finally {
        inFlight = false;
      }
    };
    pollTimerRef.current = setInterval(() => void tick(), GEN_POLL_INTERVAL_MS);
    void tick();
  };

  /** 「重新连接」：优先重订阅 SSE，拿不到 parentTaskId 才退回轮询 */
  const resumeGeneration = async (id: string) => {
    setError(null);
    setGenerating(true);
    try {
      const { snapshot, settled } = await syncGenerationFromServer(id);
      if (settled) return;
      if (snapshot.generationStatus === "running") {
        if (snapshot.parentTaskId) subscribeStream(id, snapshot.parentTaskId);
        else startPolling(id);
        return;
      }
      // idle / null：后端并没有在跑，放开按钮让用户自己决定重跑还是跳过
      setGenerating(false);
    } catch (e) {
      setGenerating(false);
      setError({ ...describeError(e, "重新连接失败"), action: skipAction });
    }
  };

  // 抽出来的"订阅 SSE 流"：startGenerate 和刷新后恢复都用
  const subscribeStream = (id: string, taskId: string) => {
    closeStream();
    // 恢复流程里有多个 await，卸载可能已经发生；此时再连就没人负责关了
    if (!mountedRef.current) return;
    sseErrorsRef.current = 0;
    setParentTaskId(taskId);
    const url = ssePathForOnboarding(id, taskId);
    // saas + 前后端分域时不带 cookie 必定 401；同源部署下这个开关无副作用
    const es = new EventSource(url, { withCredentials: true });
    eventSourceRef.current = es;

    const onEvent = (raw: MessageEvent) => {
      // 收到任何一条事件都证明链路是通的，重连计数清零
      sseErrorsRef.current = 0;
      try {
        const evt = JSON.parse(raw.data) as SSEEvent;
        handleSseEvent(evt);
      } catch {
        /* ignore malformed */
      }
    };
    const TYPES: SSEEvent["type"][] = [
      "task_started",
      "task_succeeded",
      "task_failed",
      "task_cancelled",
      "parent_progress",
    ];
    for (const t of TYPES) es.addEventListener(t, onEvent);

    es.onopen = () => {
      sseErrorsRef.current = 0;
    };

    es.onerror = () => {
      // 别在第一次 error 就 close()——那会连浏览器自带的自动重连一起放弃。
      // 只有浏览器自己关闭了连接、或连续多次重连都失败，才判定链路不可用。
      sseErrorsRef.current += 1;
      const linkDead =
        es.readyState === EventSource.CLOSED ||
        sseErrorsRef.current >= SSE_MAX_CONSECUTIVE_ERRORS;
      if (!linkDead) return;

      closeStream();
      void (async () => {
        try {
          const { snapshot, settled } = await syncGenerationFromServer(id);
          if (settled) return;
          if (snapshot.generationStatus === "running") {
            // 最常见的一支：后端还在跑，只是推送断了。降级轮询把进度补回来，
            // 而不是把用户永久留在「正在生成…」。
            startPolling(id);
            return;
          }
          setGenerating(false);
        } catch {
          setGenerating(false);
          setError({
            text: "与服务器的连接中断了，暂时拿不到生成进度。",
            action: { label: "重新连接", run: () => void resumeGeneration(id) },
          });
        }
      })();
    };
  };

  // 刷新进入 Step 4 时按当前 generationStatus 恢复 5 卡视图
  const restoreGenerationView = async (
    id: string,
    draft: { generationStatus: string | null; generatedTitles: string[]; generationError: string | null },
  ) => {
    if (!draft.generationStatus || draft.generationStatus === "idle") return;
    if (draft.generationStatus === "succeeded") {
      // 已完成：5 卡全 done + parentDone，按钮跳 Step 5（不会自动跳，等用户点）
      setGenState({
        titles: "done",
        chapter1Outline: "done",
        worldSeed: "done",
        characterSeed: "done",
        threeAct: "done",
        parentDone: true,
        generatedTitles: draft.generatedTitles,
        progress: { done: GEN_ITEM_TOTAL, total: GEN_ITEM_TOTAL },
      });
      return;
    }
    if (draft.generationStatus === "failed") {
      const reason = draft.generationError ?? "上次生成失败，请重试";
      setGenState({ ...INITIAL_GEN_STATE, errorMessage: reason });
      setError({
        text: `AI 生成失败：${reason}`,
        action: skipAction,
        kind: "generation",
      });
      // 失败的那一轮也把 5 张卡还原出来，让用户看得到是哪一项挂了
      await apiOnboarding
        .generationStatus(id)
        .then((s) => {
          if (!mountedRef.current) return;
          const statuses = applyChildStatuses(s.children);
          setGenState((cur) => ({
            ...cur,
            ...statuses,
            progress: progressOf(statuses),
          }));
        })
        .catch(() => {});
      return;
    }
    // running：拿子任务状态 + parentTaskId 重新订阅（与断线降级共用同一条恢复路径）
    try {
      const { snapshot, settled } = await syncGenerationFromServer(id);
      if (settled || !mountedRef.current) return;
      setGenerating(true);
      if (snapshot.parentTaskId) subscribeStream(id, snapshot.parentTaskId);
      else startPolling(id);
    } catch {
      // 拿不到状态：保持 idle，让用户点"重新生成"
    }
  };

  /**
   * 放弃 AI 生成，直接去命名并建作品。
   * 后端 commit 事务对"没有 AI 产物"有完整回退（只建卷一 + 第 1 章），
   * 所以这条路不依赖 LLM 可用——它是未配 key / 配额耗尽时唯一能建出作品的入口。
   */
  const skipAi = () => {
    closeStream();
    setGenerating(false);
    setAiSkipped(true);
    setError(null);
    setStep(5);
  };

  const skipAction = { label: "跳过 AI，直接创建", run: skipAi };

  /** 草稿没建成时所有写操作都无从下手，给出重建入口而不是静默 return */
  const requireDraft = (): string | null => {
    if (draftId) return draftId;
    setError({
      text: "草稿还没创建成功，无法继续。",
      action: { label: "重新创建草稿", run: () => void createDraft() },
    });
    return null;
  };

  const startGenerate = async () => {
    if (generating) return;
    const id = requireDraft();
    if (!id) return;
    // 后端同样卡 10 字。提前拦一道，把提示落回它该在的那一步。
    if (state.oneLiner.trim().length < ONE_LINER_MIN) {
      setError({
        text: `AI 需要至少 ${ONE_LINER_MIN} 个字的一句话故事才能生成设定。`,
        action: {
          label: "回到第 1 步补充",
          run: () => {
            setError(null);
            setStep(1);
          },
        },
      });
      return;
    }
    setError(null);
    setAiSkipped(false);
    // 先给 0/5：第一条 parent_progress 要等第一个子任务跑完（5-10 秒），
    // 那之前进度条不出现的话，用户会以为什么都没发生
    setGenState({
      ...INITIAL_GEN_STATE,
      progress: { done: 0, total: GEN_ITEM_TOTAL },
    });
    setGenerating(true);
    setCancelling(false);
    try {
      const res = await apiOnboarding.generate(id);
      subscribeStream(id, res.parentTaskId);
    } catch (e) {
      setGenerating(false);
      setError({ ...describeError(e, "启动生成失败"), action: skipAction });
    }
  };

  /**
   * 取消整轮生成。后端按父任务级联取消子任务，终态由 SSE 的 task_cancelled 送回；
   * 如果流已经断了，2 秒后自己收尾，不能让按钮卡在「取消中…」。
   */
  const cancelGenerate = async () => {
    if (!parentTaskId || cancelling) return;
    setCancelling(true);
    try {
      await apiAiTasks.cancel(parentTaskId);
      setTimeout(() => {
        if (!mountedRef.current) return;
        setCancelling(false);
        if (generatingRef.current)
          finishGenerate(
            [],
            "已取消",
            "AI 生成已取消。可以重新生成，或跳过 AI 直接创建作品。",
          );
      }, 2000);
    } catch (e) {
      setCancelling(false);
      setError(describeError(e, "取消失败"));
    }
  };

  const handleSseEvent = (evt: SSEEvent) => {
    switch (evt.type) {
      case "task_started": {
        const key = TYPE_TO_KEY[evt.taskType as AITaskType];
        if (key) setGenState((s) => ({ ...s, [key]: "running" }));
        break;
      }
      case "task_succeeded": {
        if (evt.taskType === "onboard_seed_all") {
          // 父任务完成 → 收尾，进入 step 5
          finishGenerate(undefined, null);
          return;
        }
        const key = TYPE_TO_KEY[evt.taskType as AITaskType];
        if (!key) return;
        setGenState((s) => {
          const next: GenState = { ...s, [key]: "done" };
          if (key === "titles") {
            const titles = (evt.output as { titles?: string[] })?.titles;
            if (titles?.length) {
              next.generatedTitles = titles;
            }
          }
          return next;
        });
        // 第一个 titles 出来时，预填 title 输入框，但只在用户没自己改过时
        if (evt.taskType === "onboard_titles") {
          const titles = (evt.output as { titles?: string[] })?.titles;
          if (titles?.length) {
            setState((cur) =>
              cur.title.trim() ? cur : { ...cur, title: titles[0] },
            );
          }
        }
        break;
      }
      case "task_failed": {
        if (evt.taskType === "onboard_seed_all") {
          finishGenerate([], evt.error?.message ?? "生成失败");
          return;
        }
        const key = TYPE_TO_KEY[evt.taskType as AITaskType];
        const reason = evt.error?.message ?? "AI 生成失败";
        // 子任务失败后父任务不会再有终态事件，这里不自行收尾就会永久停在「正在生成…」。
        // 保留 SSE 连接让剩余卡片继续更新，但按钮要放开，让用户能重试或跳过。
        setGenerating(false);
        setGenState((s) => ({
          ...s,
          ...(key ? { [key]: "error" as GenItemStatus } : null),
          errorMessage: s.errorMessage ?? reason,
        }));
        setError({
          text: key
            ? `「${GEN_ITEM_LABEL[key]}」生成失败：${reason}`
            : `AI 生成失败：${reason}`,
          action: skipAction,
          kind: "generation",
        });
        break;
      }
      case "task_cancelled":
        finishGenerate(
          [],
          "已取消",
          "AI 生成已取消。可以重新生成，或跳过 AI 直接创建作品。",
        );
        break;
      case "parent_progress":
        // 仅驱动进度条，不改变 step 流转（终态一律以 task_succeeded / task_failed 为准）
        setGenState((s) => ({
          ...s,
          progress: {
            done: evt.completedChildren,
            total: evt.totalChildren || GEN_ITEM_TOTAL,
          },
        }));
        break;
    }
  };

  const finishGenerate = (
    titles: string[] | undefined,
    err: string | null,
    /** 错误条文案；缺省时按"生成失败"措辞包装 err */
    banner?: string,
  ) => {
    closeStream();
    setGenerating(false);
    setGenState((s) => ({
      ...s,
      parentDone: !err,
      errorMessage: err ?? undefined,
      generatedTitles: titles ?? s.generatedTitles,
    }));
    if (err)
      setError((cur) =>
        cur?.kind === "generation"
          ? cur
          : {
              text: banner ?? `AI 生成失败：${err}`,
              action: skipAction,
              kind: "generation",
            },
      );
    if (!err) {
      // 生成完成 → 推到 Step 5
      setStep(5);
      // title 兜底：如果 SSE 流里没拿到 titles（比如断线兜底走 detail），也补一次
      if (titles && titles.length > 0) {
        setState((cur) =>
          cur.title.trim() ? cur : { ...cur, title: titles[0] },
        );
      }
    }
  };

  const goNext = () => {
    if (step === 4 && !generating && !genState.parentDone) {
      void startGenerate();
      return;
    }
    if (step < 5) setStep((s) => s + 1);
  };

  const goBack = () => {
    if (step > 1) setStep((s) => s - 1);
  };

  // ----- Step 5「即将创建」清单：让用户在入库前看到并剔除跑偏的角色 / 规则 -----
  const [preview, setPreview] = useState<GeneratedPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [charPicks, setCharPicks] = useState<boolean[]>([]);
  const [rulePicks, setRulePicks] = useState<boolean[]>([]);

  useEffect(() => {
    if (step !== 5 || !draftId) return;
    let alive = true;
    setPreviewLoading(true);
    apiOnboarding
      .detail(draftId)
      .then((d) => {
        if (!alive) return;
        const chars = d.generatedChars ?? [];
        const rules = d.generatedRules ?? [];
        setPreview({
          chars,
          rules,
          outline: d.generatedOutline,
          summary: d.generatedSummary,
        });
        setCharPicks(chars.map(() => true));
        setRulePicks(rules.map(() => true));
      })
      .catch(() => {
        // 清单拿不到不影响创建：commit 不带 selected* 时后端默认全选
        if (alive) setPreview(null);
      })
      .finally(() => {
        if (alive) setPreviewLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [step, draftId]);

  const handleCommit = async () => {
    if (!state.title.trim() || committing) return;
    const id = requireDraft();
    if (!id) return;
    setCommitting(true);
    setError(null);
    try {
      const body: CommitOnboardingInput = { title: state.title.trim() };
      // 只在清单真的加载出来时才发 index，否则会被误解成"一个都不要"
      if (preview) {
        body.selectedCharIndices = charPicks
          .map((on, i) => (on ? i : -1))
          .filter((i) => i >= 0);
        body.selectedRuleIndices = rulePicks
          .map((on, i) => (on ? i : -1))
          .filter((i) => i >= 0);
      }
      const res = await apiOnboarding.commit(id, body);
      draftStorage.clear();
      router.replace(`/write?work=${res.workId}&chapter=${res.firstChapterId}`);
    } catch (e) {
      setCommitting(false);
      setError(describeError(e, "创建失败"));
    }
  };

  // ----- 离开 / 放弃草稿 -----
  const leaveKeepingDraft = () => {
    setLeaveOpen(false);
    router.push("/");
  };

  const discardDraft = async () => {
    setDiscarding(true);
    closeStream();
    const id = draftId;
    draftStorage.clear();
    if (id) {
      // 已提交的草稿后端会 409，本地已经清干净了，不必再打扰用户
      await apiOnboarding.remove(id).catch(() => {});
    }
    router.push("/");
  };

  /** 恢复提示条上的「重新开始」：丢掉旧草稿，就地换一份空白的，不用离开页面 */
  const restartDraft = async () => {
    const old = draftId;
    closeStream();
    draftStorage.clear();
    setDraftId(null);
    setRestored(false);
    setSuspended(false);
    setError(null);
    setState(initialState);
    setStep(1);
    setGenState({ ...INITIAL_GEN_STATE });
    setAiSkipped(false);
    setPreview(null);
    setParentTaskId(null);
    setGenerating(false);
    if (old) await apiOnboarding.remove(old).catch(() => {});
    await createDraft();
  };

  const filledCoreFields = [
    state.desire,
    state.obstacle,
    state.flaw,
    state.conflict,
    state.cost,
  ].filter((v) => v.trim().length > 0).length;

  /** 主按钮为什么灰着——同时用于按钮 title 与底栏的一行说明 */
  const forwardBlockReason = (): string | null => {
    if (step === 1) {
      const len = state.oneLiner.trim().length;
      return len >= ONE_LINER_MIN
        ? null
        : `一句话故事还需 ${ONE_LINER_MIN - len} 个字`;
    }
    if (step === 2)
      return filledCoreFields >= 3
        ? null
        : `核心设定至少完成 3 项（已完成 ${filledCoreFields} 项）`;
    if (step === 3) return state.genre ? null : "请选择题材";
    return null;
  };

  const canForward = () => forwardBlockReason() === null;
  const blockReason = forwardBlockReason();

  /**
   * 全局快捷键。用 ref 转发而不是把一堆 state 塞进依赖数组：
   * 这个 handler 读了近十个会变的值，漏一个就是难查的陈旧闭包。
   */
  const hotkeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    hotkeyRef.current = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (leaveOpen) setLeaveOpen(false);
        else if (error) setError(null);
        else setLeaveOpen(true);
        return;
      }
      // ⌘/Ctrl+Enter = 下一步：多行 textarea 里裸 Enter 得留给换行
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        if (leaveOpen || committing || generating) return;
        e.preventDefault();
        if (step === 5) {
          if (state.title.trim()) void handleCommit();
        } else if (canForward()) {
          goNext();
        }
      }
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => hotkeyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** 步骤指示器只允许回跳到已完成的步骤：往前跳会绕开校验 */
  const canJumpTo = (id: number) =>
    id < step && !generating && !committing && !bootstrapping;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-bg overflow-hidden">
      {/* 顶部 */}
      <header className="h-14 px-6 bg-panel border-b border-border flex items-center shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-brand text-white grid place-items-center">
            <IconLogo width={16} height={16} />
          </div>
          <span className="font-semibold text-[15px]">新建小说</span>
        </div>

        <button
          onClick={() => setLeaveOpen(true)}
          className="ml-auto w-8 h-8 grid place-items-center rounded-lg text-text-soft hover:bg-bg hover:text-text transition-colors"
          title="关闭（Esc）"
          aria-label="关闭创建向导"
        >
          <IconClose width={16} height={16} />
        </button>
      </header>

      {/* 步骤指示器 */}
      <div className="bg-panel border-b border-border px-8 py-5 shrink-0">
        <div className="max-w-[1080px] mx-auto flex items-center">
          {steps.map((s, i) => {
            const active = step === s.id;
            const done = step > s.id;
            const jumpable = canJumpTo(s.id);
            return (
              <div key={s.id} className="flex items-center flex-1 last:flex-none">
                <button
                  type="button"
                  disabled={!jumpable}
                  onClick={() => setStep(s.id)}
                  title={jumpable ? `回到第 ${s.id} 步：${s.label}` : undefined}
                  className={`flex items-center gap-2.5 rounded-lg -m-1 p-1 transition-colors ${
                    jumpable
                      ? "cursor-pointer hover:bg-bg"
                      : "cursor-default"
                  }`}
                >
                  <div
                    className={`w-7 h-7 rounded-full grid place-items-center text-[12px] font-semibold transition-colors ${
                      done
                        ? "bg-brand text-white"
                        : active
                        ? "bg-brand text-white shadow-[0_0_0_4px_rgba(108,92,231,0.18)]"
                        : "bg-bg text-text-mute"
                    }`}
                  >
                    {done ? <IconCheck width={14} height={14} /> : s.id}
                  </div>
                  <span
                    className={`text-[13px] whitespace-nowrap ${
                      active
                        ? "text-text font-medium"
                        : done
                        ? "text-text-soft"
                        : "text-text-mute"
                    }`}
                  >
                    {s.label}
                  </span>
                </button>
                {i < steps.length - 1 && (
                  <div className="flex-1 h-px bg-border mx-4" />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 另一个标签页接管了写入权。文案说"已停止保存"，就必须真的停——
          上面的防抖 effect 在 suspended 时直接 return，没有偷偷发请求 */}
      {suspended && (
        <div className="bg-warn/10 border-b border-warn/30 px-8 py-2.5 shrink-0">
          <div className="max-w-[1080px] mx-auto flex items-center gap-2.5 text-[12.5px]">
            <IconAlertTriangle
              width={15}
              height={15}
              className="text-warn shrink-0"
            />
            <span className="flex-1 min-w-0 text-text">
              另一个标签页正在编辑同一份草稿。为避免互相覆盖，本页已停止自动保存——
              在这里做的修改不会生效。
            </span>
            <button
              onClick={takeOverEditing}
              className="shrink-0 h-7 px-3 rounded-lg border border-warn/50 text-[12px] text-warn hover:bg-warn/10 transition-colors"
            >
              在本页继续编辑
            </button>
          </div>
        </div>
      )}

      {/* 恢复的草稿要说清楚，否则用户会以为"新建"按钮坏了 */}
      {restored && !suspended && (
        <div className="bg-brand-50/60 border-b border-brand/20 px-8 py-2.5 shrink-0">
          <div className="max-w-[1080px] mx-auto flex items-center gap-2.5 text-[12.5px]">
            <IconInfo width={15} height={15} className="text-brand shrink-0" />
            <span className="flex-1 min-w-0 text-text">
              已恢复上次未完成的草稿，接着填就行。
            </span>
            <button
              onClick={() => void restartDraft()}
              className="shrink-0 h-7 px-3 rounded-lg border border-brand/40 text-[12px] text-brand hover:bg-brand/10 transition-colors"
            >
              重新开始
            </button>
            <button
              onClick={() => setRestored(false)}
              aria-label="知道了"
              title="知道了"
              className="shrink-0 w-7 h-7 grid place-items-center rounded-lg text-text-mute hover:bg-panel hover:text-text transition-colors"
            >
              <IconClose width={13} height={13} />
            </button>
          </div>
        </div>
      )}

      {/* 全局错误条：所有步骤共用，放在滚动区之外，不会被内容顶出视野 */}
      {error && (
        <div className="bg-danger/5 border-b border-danger/30 px-8 py-2.5 shrink-0">
          <div className="max-w-[1080px] mx-auto flex items-start gap-2.5">
            <IconAlertTriangle
              width={15}
              height={15}
              className="text-danger shrink-0 mt-[3px]"
            />
            <div className="flex-1 min-w-0 text-[12.5px] leading-relaxed">
              <div className="text-text">{error.text}</div>
            </div>
            {error.action && (
              <button
                onClick={error.action.run}
                className="shrink-0 h-7 px-3 rounded-lg border border-danger/40 text-[12px] text-danger hover:bg-danger/10 transition-colors"
              >
                {error.action.label}
              </button>
            )}
            <button
              onClick={() => setError(null)}
              aria-label="关闭提示"
              title="关闭提示"
              className="shrink-0 w-7 h-7 grid place-items-center rounded-lg text-text-mute hover:bg-panel hover:text-text transition-colors"
            >
              <IconClose width={13} height={13} />
            </button>
          </div>
        </div>
      )}

      {/* 内容区 */}
      <main className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-[1080px] mx-auto px-8 py-10">
          {bootstrapping ? (
            <BootstrapSkeleton />
          ) : (
            <>
              {step === 1 && (
                <Step1
                  value={state.oneLiner}
                  onChange={(v) => update({ oneLiner: v })}
                />
              )}
              {step === 2 && <Step2 state={state} update={update} />}
              {step === 3 && <Step3 state={state} update={update} />}
              {step === 4 && (
                <Step4
                  state={state}
                  generating={generating}
                  gen={genState}
                  onSkipAi={skipAi}
                />
              )}
              {step === 5 && (
                <Step5
                  state={state}
                  generatedTitles={genState.generatedTitles ?? []}
                  committing={committing}
                  aiSkipped={aiSkipped}
                  preview={preview}
                  previewLoading={previewLoading}
                  charPicks={charPicks}
                  rulePicks={rulePicks}
                  onToggleChar={(i) =>
                    setCharPicks((p) => p.map((v, j) => (j === i ? !v : v)))
                  }
                  onToggleRule={(i) =>
                    setRulePicks((p) => p.map((v, j) => (j === i ? !v : v)))
                  }
                  onTitleChange={(v) => update({ title: v })}
                  onEnter={handleCommit}
                  onBack={() => setLeaveOpen(true)}
                />
              )}
            </>
          )}
        </div>
      </main>

      {/* 底部操作栏 */}
      {step !== 5 && (
        <footer className="h-16 bg-panel border-t border-border px-8 flex items-center shrink-0">
          {step > 1 ? (
            <button
              onClick={goBack}
              className="flex items-center gap-1.5 h-9 px-4 rounded-lg text-[13px] text-text-soft hover:bg-bg hover:text-text transition-colors"
            >
              <IconArrowLeft width={14} height={14} />
              上一步
            </button>
          ) : (
            <button
              onClick={() => setLeaveOpen(true)}
              className="text-[13px] text-text-mute hover:text-text transition-colors"
              title="草稿会保留在这台设备上，随时可以回来继续"
            >
              稍后再说
            </button>
          )}

          <div className="ml-auto flex items-center gap-3">
            {/* 「草稿未保存」优先于"还差几个字"：前者会丢数据，不能被后者盖住 */}
            {saveState === "failed" ? (
              <span className="text-[12px] text-danger">草稿未保存</span>
            ) : blockReason ? (
              <span className="text-[12px] text-text-mute">{blockReason}</span>
            ) : saveState === "saving" ? (
              <span className="text-[12px] text-text-mute">保存中…</span>
            ) : saveState === "saved" ? (
              <span className="text-[12px] text-text-mute">草稿已保存</span>
            ) : null}
            <span className="text-[12px] text-text-mute">
              {step}/{steps.length}
            </span>
            {step === 4 && generating && parentTaskId && (
              <button
                onClick={() => void cancelGenerate()}
                disabled={cancelling}
                className="h-9 px-3 rounded-lg border border-border text-[13px] text-text-soft hover:border-danger/50 hover:text-danger transition-colors disabled:opacity-50"
                title="中止这一轮生成（后台任务也会一并取消）"
              >
                {cancelling ? "取消中…" : "取消生成"}
              </button>
            )}
            {step === 4 && !generating && (
              <button
                onClick={skipAi}
                className="h-9 px-3 rounded-lg text-[13px] text-text-soft hover:bg-bg hover:text-text transition-colors"
                title="不使用 AI，直接给作品命名并进入写作"
              >
                跳过 AI，直接创建
              </button>
            )}
            <button
              onClick={goNext}
              disabled={!canForward() || generating || bootstrapping}
              title={blockReason ?? "⌘/Ctrl + Enter"}
              className="flex items-center gap-1.5 h-9 px-6 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium shadow-sm transition-colors disabled:bg-border disabled:text-text-mute disabled:cursor-not-allowed"
            >
              {step === 4
                ? generating
                  ? "正在生成…"
                  : genState.parentDone
                    ? "下一步"
                    : genState.errorMessage
                      ? "重新生成"
                      : "开始生成"
                : "下一步"}
              {!generating && <IconArrowRight width={14} height={14} />}
            </button>
          </div>
        </footer>
      )}

      {leaveOpen && (
        <LeaveDialog
          discarding={discarding}
          onClose={() => setLeaveOpen(false)}
          onKeep={leaveKeepingDraft}
          onDiscard={() => void discardDraft()}
        />
      )}
    </div>
  );
}

// ---------- 骨架 / 离开确认 ----------
function BootstrapSkeleton() {
  return (
    <div className="animate-pulse">
      <div className="h-8 w-64 rounded-lg bg-panel" />
      <div className="mt-3 h-4 w-40 rounded bg-panel" />
      <div className="mt-7 h-32 w-full rounded-xl bg-panel" />
      <div className="mt-6 flex gap-2">
        <div className="h-7 w-32 rounded-full bg-panel" />
        <div className="h-7 w-40 rounded-full bg-panel" />
        <div className="h-7 w-28 rounded-full bg-panel" />
      </div>
      <div className="mt-6 text-[12px] text-text-mute">正在准备草稿…</div>
    </div>
  );
}

/**
 * 关闭向导时的去向确认。默认保留草稿（下次自动接着填），
 * 但必须同时给"放弃"这条路——否则用户想重头来过时只会看到旧内容复活。
 */
function LeaveDialog({
  discarding,
  onClose,
  onKeep,
  onDiscard,
}: {
  discarding: boolean;
  onClose: () => void;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 px-6"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="w-full max-w-[400px] rounded-2xl bg-panel border border-border shadow-xl p-6"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="离开创建向导"
      >
        <div className="text-[15px] font-semibold">离开创建向导？</div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-text-soft">
          草稿已经保存。下次在这台设备上点「新建小说」会自动接着填
          （换浏览器则接不上，只能重新开始）。不想要的话可以直接放弃。
        </p>
        <div className="mt-6 space-y-2">
          <button
            onClick={onKeep}
            disabled={discarding}
            className="w-full h-10 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium transition-colors disabled:opacity-50"
          >
            保存草稿，稍后继续
          </button>
          <button
            onClick={onDiscard}
            disabled={discarding}
            className="w-full h-10 rounded-lg border border-danger/40 text-[13px] text-danger hover:bg-danger/10 transition-colors disabled:opacity-50"
          >
            {discarding ? "正在放弃…" : "放弃草稿"}
          </button>
          <button
            onClick={onClose}
            disabled={discarding}
            className="w-full h-10 rounded-lg text-[13px] text-text-soft hover:bg-bg hover:text-text transition-colors disabled:opacity-50"
          >
            继续填写
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- Step 1 ----------
function Step1({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const [picks, setPicks] = useState(oneLinerSuggestions.slice(0, 4));
  // 受控组件被程序化赋值后浏览器原生撤销栈救不回来，只能自己留一份
  const [replaced, setReplaced] = useState<string | null>(null);
  const reroll = () => {
    const shuffled = [...oneLinerSuggestions].sort(() => Math.random() - 0.5);
    setPicks(shuffled.slice(0, 4));
  };
  const len = value.trim().length;
  const tooShort = len < ONE_LINER_MIN;

  const applySuggestion = (s: string) => {
    setReplaced(value.trim() && value !== s ? value : null);
    onChange(s);
  };

  return (
    <div className="grid grid-cols-[1fr_400px] gap-12 items-start">
      <div>
        <h1 className="text-[28px] font-semibold tracking-tight">
          用一句话描述你的故事
        </h1>
        <p className="text-[13px] text-text-soft mt-2">
          一个好的开头，是创作成功的一半
        </p>

        <div className="mt-7 relative">
          <textarea
            value={value}
            autoFocus
            onChange={(e) => {
              setReplaced(null);
              onChange(e.target.value);
            }}
            maxLength={ONE_LINER_MAX}
            placeholder="例如：被视为废物的少年，意外觉醒禁忌血脉，从此踏上复仇之路"
            className="w-full h-32 px-4 py-3 rounded-xl bg-panel border border-border focus:border-brand focus:outline-none text-[14px] leading-relaxed resize-none placeholder:text-text-mute shadow-sm"
          />
          <div className="absolute bottom-3 right-4 text-[11px] text-text-mute">
            {value.length}/{ONE_LINER_MAX}
          </div>
        </div>

        <div
          className={`mt-2 text-[11.5px] ${
            tooShort && len > 0 ? "text-warn" : "text-text-mute"
          }`}
        >
          {tooShort
            ? len === 0
              ? `至少 ${ONE_LINER_MIN} 个字`
              : `还差 ${ONE_LINER_MIN - len} 个字`
            : "AI 会基于这句话生成标题、世界观与角色"}
        </div>

        <div className="mt-6">
          <div className="flex items-center gap-2 mb-2.5">
            <span className="text-[12px] text-text-soft">推荐试试：</span>
            {replaced !== null && (
              <span className="text-[11.5px] text-text-mute">
                已替换你原来的内容
                <button
                  onClick={() => {
                    onChange(replaced);
                    setReplaced(null);
                  }}
                  className="ml-1.5 text-brand hover:underline"
                >
                  撤销
                </button>
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {picks.map((s, i) => (
              <button
                key={i}
                onClick={() => applySuggestion(s)}
                title={value.trim() ? "会替换当前内容（可撤销）" : undefined}
                className="px-3 py-1.5 rounded-full bg-panel border border-border text-[12px] text-text-soft hover:border-brand hover:text-brand transition-colors"
              >
                {s}
              </button>
            ))}
          </div>
          <button
            onClick={reroll}
            className="flex items-center gap-1.5 mt-4 text-[12px] text-brand hover:underline"
          >
            <IconRefresh width={12} height={12} />
            换一批
          </button>
        </div>
      </div>

      <FeatherDecor />
    </div>
  );
}

// ---------- Step 2 ----------
function Step2({
  state,
  update,
}: {
  state: WizardState;
  update: (p: Partial<WizardState>) => void;
}) {
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiFilled, setAiFilled] = useState(false);
  const allCoreFilled = (["desire", "obstacle", "flaw", "conflict", "cost"] as const).every(
    (k) => state[k].trim().length > 0,
  );

  // 只填空着的格子：作者已经写了的不覆盖。题材 / 风格 / 标签作为第 3 步的预选，
  // 作者已经选过的同样不覆盖
  async function aiFill() {
    setAiBusy(true);
    setAiError(null);
    try {
      const { output: o } = await apiTools.coreSuggest({ oneLiner: state.oneLiner });
      const patch: Partial<WizardState> = {};
      (["desire", "obstacle", "flaw", "conflict", "cost"] as const).forEach((k) => {
        if (!state[k].trim()) patch[k] = o[k].slice(0, CORE_FIELD_MAX);
      });
      if (!state.genre) patch.genre = o.genre;
      if (state.style === "classic") patch.style = o.style;
      if (state.labels.length === 0) patch.labels = o.tags.slice(0, 5);
      update(patch);
      setAiFilled(true);
    } catch (e) {
      setAiError(formatApiError(e, { fallback: "AI 填写失败，请重试或自己填写" }));
    } finally {
      setAiBusy(false);
    }
  }

  const fields: {
    key: keyof Pick<
      WizardState,
      "desire" | "obstacle" | "flaw" | "conflict" | "cost"
    >;
    label: string;
    desc: string;
    placeholder: string;
  }[] = [
    {
      key: "desire",
      label: "主角欲望",
      desc: "主角想要什么",
      placeholder: "证明自己不是废物，重夺家族继承权",
    },
    {
      key: "obstacle",
      label: "外部阻碍",
      desc: "来自外部世界的对抗",
      placeholder: "父亲的压制、九大家族的围剿",
    },
    {
      key: "flaw",
      label: "内心缺陷",
      desc: "主角的内在弱点",
      placeholder: "自卑、易怒、对至亲的过度渴望认可",
    },
    {
      key: "conflict",
      label: "核心冲突",
      desc: "欲望与内心的撕扯",
      placeholder: "想要复仇，却又渴望父亲的认同",
    },
    {
      key: "cost",
      label: "失败代价",
      desc: "如果失败，主角会失去什么",
      placeholder: "母亲的真相永远被掩埋，自己被流放",
    },
  ];

  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight">核心设定</h1>
          <p className="text-[13px] text-text-soft mt-2">
            构建角色驱动的张力模型，
            <span className="font-medium text-text">
              已填 {fields.filter((f) => state[f.key].trim().length > 0).length} / 5 项
            </span>
            （至少完成 3 项即可继续）
          </p>
        </div>
        <button
          type="button"
          onClick={aiFill}
          disabled={aiBusy || allCoreFilled}
          title={allCoreFilled ? "五项都已填写；想让 AI 重写某一项，先清空它" : undefined}
          className="mt-1 shrink-0 inline-flex items-center gap-1.5 px-3.5 h-9 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-60"
        >
          <IconSparkle width={14} height={14} />
          {aiBusy
            ? "AI 正在起草…（约 10 秒）"
            : allCoreFilled
              ? "五项已填好"
              : aiFilled
                ? "起草空着的项"
                : "AI 帮我填"}
        </button>
      </div>
      {aiError && <p className="mt-2 text-[12px] text-danger">{aiError}</p>}
      {aiFilled && !aiError && (
        <p className="mt-2 text-[12px] text-text-mute">
          已按你的一句话故事起草（你写过的项没有改动），题材和标签也在下一步预选好了。改成你自己的说法效果更好。
        </p>
      )}

      <div className="mt-7 grid grid-cols-2 gap-4 pb-12">
        {fields.map((f) => {
          const len = state[f.key].length;
          const filled = state[f.key].trim().length > 0;
          return (
            <div
              key={f.key}
              className={`p-4 rounded-xl border bg-panel transition-colors ${
                filled ? "border-brand/40" : "border-border"
              }`}
            >
              <div className="flex items-center gap-2 mb-1">
                <span className="text-[13px] font-semibold">{f.label}</span>
                {filled && (
                  <IconCheckCircle
                    width={13}
                    height={13}
                    className="text-success"
                  />
                )}
              </div>
              <div className="text-[11.5px] text-text-mute mb-2.5">
                {f.desc}
              </div>
              <textarea
                value={state[f.key]}
                onChange={(e) => update({ [f.key]: e.target.value } as Partial<WizardState>)}
                maxLength={CORE_FIELD_MAX}
                placeholder={f.placeholder}
                className="w-full h-16 px-3 py-2 rounded-lg bg-bg border border-transparent focus:border-brand focus:bg-panel focus:outline-none text-[13px] leading-relaxed resize-none placeholder:text-text-mute"
              />
              <div
                className={`mt-1 text-right text-[10.5px] ${
                  len >= CORE_FIELD_MAX ? "text-warn" : "text-text-mute"
                }`}
              >
                {len}/{CORE_FIELD_MAX}
              </div>
            </div>
          );
        })}

        {/* 提示卡：之前写「写好后我会帮你校验」，但并没有任何校验——换成如实的说明 */}
        <div className="p-4 rounded-xl border border-dashed border-brand/40 bg-brand-50/40 col-span-2 flex items-start gap-3">
          <div className="w-8 h-8 rounded-lg bg-brand text-white grid place-items-center shrink-0">
            <IconSparkle width={14} height={14} />
          </div>
          <div className="text-[12.5px] text-text-soft leading-relaxed">
            这五项决定了 AI 之后写出来的东西往哪个方向走。不知道怎么写，就先让 AI 按你的一句话故事起个草稿再改。
            正式开写后随时可在「构思 → 故事内核」页修改。
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- Step 3 ----------
function Step3({
  state,
  update,
}: {
  state: WizardState;
  update: (p: Partial<WizardState>) => void;
}) {
  const [customTag, setCustomTag] = useState("");
  // 标签池是通用网文标签（热血 / 无敌流…），写悬疑、文艺的作者找不到合适的——允许自己填
  const addCustomTag = () => {
    const t = customTag.trim().slice(0, 8);
    if (!t || state.labels.includes(t) || state.labels.length >= 5) return;
    update({ labels: [...state.labels, t] });
    setCustomTag("");
  };
  // AI 起草或自己填的、不在预设池里的标签，也要显示出来才能取消
  const extraLabels = state.labels.filter((l) => !labelPool.includes(l));
  const toggleLabel = (lbl: string) => {
    const has = state.labels.includes(lbl);
    update({
      labels: has
        ? state.labels.filter((l) => l !== lbl)
        : state.labels.length < 5
        ? [...state.labels, lbl]
        : state.labels,
    });
  };

  return (
    <div>
      <h1 className="text-[28px] font-semibold tracking-tight">类型与风格</h1>
      <p className="text-[13px] text-text-soft mt-2">
        AI 会根据这些选择，调整生成的世界观、用词、节奏与桥段偏好
      </p>

      {/* 题材 */}
      <div className="mt-7">
        <div className="text-[13px] font-semibold mb-3">选择题材</div>
        <div className="grid grid-cols-4 gap-3">
          {genreOptions.map((g) => {
            const active = state.genre === g.id;
            return (
              <button
                key={g.id}
                onClick={() => update({ genre: g.id })}
                className={`p-4 rounded-xl border bg-panel text-left transition-all ${
                  active
                    ? "border-brand bg-brand-50/60 shadow-sm"
                    : "border-border hover:border-brand/40"
                }`}
              >
                <div className="text-2xl mb-1.5">{g.emoji}</div>
                <div className="text-[13px] font-medium">{g.name}</div>
                <div className="text-[11px] text-text-mute mt-0.5">
                  {g.hint}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 标签 */}
      <div className="mt-7">
        <div className="flex items-center mb-3">
          <span className="text-[13px] font-semibold">补充标签</span>
          <span className="ml-2 text-[11.5px] text-text-mute">
            选填，最多 5 个 ({state.labels.length}/5)
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {[...extraLabels, ...labelPool].map((lbl) => {
            const active = state.labels.includes(lbl);
            // 满 5 个后未选中的直接禁掉：之前是静默 no-op，用户只会以为按钮坏了
            const capped = !active && state.labels.length >= 5;
            return (
              <button
                key={lbl}
                onClick={() => toggleLabel(lbl)}
                disabled={capped}
                title={capped ? "最多选 5 个，先取消一个再选" : undefined}
                className={`px-3 py-1.5 rounded-full text-[12px] border transition-colors ${
                  active
                    ? "bg-brand text-white border-brand"
                    : capped
                      ? "bg-panel text-text-mute border-border-soft opacity-50 cursor-not-allowed"
                      : "bg-panel text-text-soft border-border hover:border-brand hover:text-brand"
                }`}
              >
                {lbl}
              </button>
            );
          })}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addCustomTag();
            }}
            className="inline-flex items-center gap-1"
          >
            <input
              value={customTag}
              onChange={(e) => setCustomTag(e.target.value)}
              onKeyDown={(e) => {
                // 中文输入法用回车上屏，那一下不能当成「添加」
                if (e.key === "Enter" && isComposingEnter(e)) e.preventDefault();
              }}
              maxLength={8}
              disabled={state.labels.length >= 5}
              placeholder="自定义标签，回车添加"
              className="w-36 px-3 py-1.5 rounded-full text-[12px] border border-dashed border-border bg-panel focus:border-brand focus:outline-none disabled:opacity-50"
            />
          </form>
        </div>
      </div>

      {/* 写作风格 */}
      <div className="mt-7">
        <div className="text-[13px] font-semibold mb-3">写作风格</div>
        <div className="grid grid-cols-3 gap-3">
          {styleOptions.map((s) => {
            const active = state.style === s.id;
            return (
              <button
                key={s.id}
                onClick={() => update({ style: s.id })}
                className={`p-4 rounded-xl border bg-panel text-left transition-all ${
                  active
                    ? "border-brand bg-brand-50/60 shadow-sm"
                    : "border-border hover:border-brand/40"
                }`}
              >
                <div className="text-[13px] font-medium">{s.name}</div>
                <div className="text-[11.5px] text-text-mute mt-1 leading-relaxed">
                  {s.desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ---------- Step 4 ----------
function statusToProps(s: GenItemStatus): {
  loading: boolean;
  queued: boolean;
  done: boolean;
  error: boolean;
} {
  return {
    loading: s === "running",
    queued: s === "queued",
    done: s === "done",
    error: s === "error",
  };
}

function Step4({
  state,
  generating,
  gen,
  onSkipAi,
}: {
  state: WizardState;
  generating: boolean;
  gen: GenState;
  onSkipAi: () => void;
}) {
  const genre = genreOptions.find((g) => g.id === state.genre);
  const style = styleOptions.find((s) => s.id === state.style);
  const started = generating || gen.parentDone || gen.titles !== "idle";
  const progress = gen.progress;

  return (
    <div>
      <h1 className="text-[28px] font-semibold tracking-tight">
        AI 生成初始设定
      </h1>
      <p className="text-[13px] text-text-soft mt-2">
        基于你已经填写的信息，AI 会为你生成首章梗概、初始世界规则与第一批角色卡。
      </p>

      <div className="mt-7 grid grid-cols-2 gap-4 pb-12">
        {/* 输入摘要 */}
        <div className="p-5 rounded-xl border border-border bg-panel">
          <div className="text-[13px] font-semibold mb-4">已收集的信息</div>
          <div className="space-y-3 text-[12.5px]">
            <Row label="一句话故事" value={state.oneLiner || "（未填）"} />
            <Row
              label="题材 / 风格"
              value={`${genre?.emoji} ${genre?.name} · ${style?.name}`}
            />
            <Row
              label="标签"
              value={state.labels.length ? state.labels.join("、") : "（未选）"}
            />
            <Row
              label="主角欲望"
              value={state.desire || "（未填）"}
              dim={!state.desire}
            />
            <Row
              label="外部阻碍"
              value={state.obstacle || "（未填）"}
              dim={!state.obstacle}
            />
            <Row
              label="内心缺陷"
              value={state.flaw || "（未填）"}
              dim={!state.flaw}
            />
          </div>
        </div>

        {/* 即将生成 */}
        <div className="p-5 rounded-xl border border-brand/30 bg-gradient-to-br from-brand-50 to-panel">
          <div className="flex items-center mb-4">
            <div className="text-[13px] font-semibold">
              {started ? "AI 正在生成" : "AI 将为你生成"}
            </div>
            {started && progress && (
              <span className="ml-auto text-[11.5px] text-text-mute">
                {progress.done}/{progress.total} 完成
              </span>
            )}
          </div>

          {started && progress && (
            <div className="mb-3 h-1 rounded-full bg-border overflow-hidden">
              <div
                className="h-full bg-brand transition-[width] duration-500"
                style={{
                  width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%`,
                }}
              />
            </div>
          )}

          <div className="space-y-2.5">
            <GenItem
              icon={<IconWand width={14} height={14} />}
              title="作品标题候选 × 5"
              desc="基于一句话故事 + 题材生成"
              {...statusToProps(gen.titles)}
            />
            <GenItem
              icon={<IconSparkle width={14} height={14} />}
              title="首章梗概"
              desc="100 字以内的开篇预览"
              {...statusToProps(gen.chapter1Outline)}
            />
            <GenItem
              icon={<IconWand width={14} height={14} />}
              title="初始世界规则 × 3"
              desc="力量体系、规则与禁忌、地理"
              {...statusToProps(gen.worldSeed)}
            />
            <GenItem
              icon={<IconWand width={14} height={14} />}
              title="主要角色卡 × 3"
              desc="主角 + 反派 + 关键配角"
              {...statusToProps(gen.characterSeed)}
            />
            <GenItem
              icon={<IconWand width={14} height={14} />}
              title="三幕大纲骨架"
              desc="建立 / 对抗 / 解决 三段式"
              {...statusToProps(gen.threeAct)}
            />
          </div>

          <div className="mt-4 text-[11.5px] text-text-mute leading-relaxed">
            {started
              ? gen.errorMessage
                ? `生成失败：${gen.errorMessage}。可以点「重新生成」再试一次，或跳过 AI 直接创建作品。`
                : "实时进度通过服务器推送，无需刷新页面。"
              : "点击下方「开始生成」启动 AI；生成结果可在创建后随时修改。"}
          </div>

          {!generating && (
            <button
              onClick={onSkipAi}
              className="mt-3 text-[11.5px] text-brand hover:underline"
            >
              跳过 AI，直接创建作品 →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  dim,
}: {
  label: string;
  value: string;
  dim?: boolean;
}) {
  return (
    <div>
      <div className="text-[11px] text-text-mute mb-0.5">{label}</div>
      <div
        className={`leading-relaxed line-clamp-2 ${
          dim ? "text-text-mute" : "text-text"
        }`}
      >
        {value}
      </div>
    </div>
  );
}

function GenItem({
  icon,
  title,
  desc,
  loading,
  queued,
  done,
  error,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
  loading: boolean;
  queued?: boolean;
  done: boolean;
  error?: boolean;
}) {
  const stateLabel = error
    ? "失败"
    : loading
    ? "生成中…"
    : queued
    ? "排队中"
    : done
    ? "已完成"
    : desc;
  return (
    <div className="flex items-start gap-2.5 p-2.5 rounded-lg bg-panel border border-border-soft">
      <div
        className={`w-7 h-7 rounded-lg grid place-items-center shrink-0 ${
          error
            ? "bg-danger/10 text-danger"
            : done
            ? "bg-success/10 text-success"
            : loading
            ? "bg-brand-soft text-brand animate-pulse"
            : queued
            ? "bg-bg text-text-soft"
            : "bg-bg text-text-mute"
        }`}
      >
        {done ? <IconCheck width={14} height={14} /> : icon}
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-[12.5px] font-medium text-text">{title}</div>
        <div className="text-[11px] text-text-mute mt-0.5 truncate">
          {stateLabel}
        </div>
      </div>
    </div>
  );
}

// ---------- Step 5 ----------
function Step5({
  state,
  generatedTitles,
  committing,
  aiSkipped,
  preview,
  previewLoading,
  charPicks,
  rulePicks,
  onToggleChar,
  onToggleRule,
  onTitleChange,
  onEnter,
  onBack,
}: {
  state: WizardState;
  /** Step 4 AI 生成的标题候选；为空（直接跳步/生成失败）时回退到静态建议 */
  generatedTitles: string[];
  committing: boolean;
  /** 用户放弃了 AI 生成，标题与文案都不能假装"生成完成" */
  aiSkipped: boolean;
  preview: GeneratedPreview | null;
  previewLoading: boolean;
  charPicks: boolean[];
  rulePicks: boolean[];
  onToggleChar: (i: number) => void;
  onToggleRule: (i: number) => void;
  onTitleChange: (v: string) => void;
  onEnter: () => void;
  onBack: () => void;
}) {
  const genre = genreOptions.find((g) => g.id === state.genre);
  const hasAiTitles = generatedTitles.length > 0;
  const titleSuggestions = hasAiTitles
    ? generatedTitles
    : ["破晓之刃", "九霄长歌", "夜尽天明", "血脉之诺", "诸神黄昏录"];
  return (
    <div className="grid place-items-center min-h-[480px]">
      <div className="text-center max-w-[480px]">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-brand to-pink-400 grid place-items-center text-white shadow-lg">
          {aiSkipped ? (
            <IconFeather width={28} height={28} />
          ) : (
            <IconCheck width={28} height={28} />
          )}
        </div>
        <h1 className="text-[26px] font-semibold tracking-tight mt-5">
          {aiSkipped ? "给你的小说取个名字" : "生成完成，给你的小说取个名字"}
        </h1>
        <p className="text-[13px] text-text-soft mt-2">
          {aiSkipped
            ? "已跳过 AI 生成，先把作品建出来；世界观、角色与大纲都能在写作页里随时补。"
            : "标题可以稍后再改，先选一个或填一个，进入写作。"}
        </p>

        <input
          value={state.title}
          autoFocus
          onChange={(e) => onTitleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !committing && state.title.trim()) {
              e.preventDefault();
              onEnter();
            }
          }}
          placeholder="作品标题"
          maxLength={30}
          className="mt-6 w-full h-12 px-4 rounded-xl bg-panel border border-border focus:border-brand focus:outline-none text-[16px] text-center font-semibold placeholder:text-text-mute placeholder:font-normal shadow-sm"
        />

        <div className="mt-3 flex flex-wrap gap-2 justify-center">
          {titleSuggestions.map((t) => (
            <button
              key={t}
              onClick={() => onTitleChange(t)}
              className={`px-3 py-1 rounded-full text-[12px] border transition-colors ${
                state.title === t
                  ? "bg-brand text-white border-brand"
                  : "bg-panel text-text-soft border-border hover:border-brand hover:text-brand"
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="mt-2 text-[11px] text-text-mute">
          {hasAiTitles ? "AI 为你生成的候选" : "以下为通用建议，可自由改写"}
        </div>

        <div className="mt-4 text-[11.5px] text-text-mute">
          {genre?.emoji} {genre?.name}
          {state.labels.length > 0 && ` · ${state.labels.slice(0, 3).join(" · ")}`}
        </div>

        <CommitPreview
          preview={preview}
          loading={previewLoading}
          charPicks={charPicks}
          rulePicks={rulePicks}
          onToggleChar={onToggleChar}
          onToggleRule={onToggleRule}
          disabled={committing}
        />

        <div className="mt-7 flex items-center justify-center gap-3">
          <button
            onClick={onBack}
            disabled={committing}
            className="h-10 px-5 rounded-lg text-[13px] text-text-soft hover:bg-bg hover:text-text transition-colors disabled:opacity-50"
          >
            返回工作台
          </button>
          <button
            onClick={onEnter}
            disabled={!state.title.trim() || committing}
            className="flex items-center gap-1.5 h-10 px-6 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium shadow-sm transition-colors disabled:bg-border disabled:text-text-mute disabled:cursor-not-allowed"
          >
            {committing ? "正在创建…" : "进入写作"}
            {!committing && <IconArrowRight width={14} height={14} />}
          </button>
        </div>
      </div>
    </div>
  );
}

const ROLE_LABEL: Record<string, string> = {
  hero: "主角",
  heroine: "女主",
  villain: "反派",
  ally: "盟友",
  mystery: "神秘",
  other: "其他",
};

const RULE_CATEGORY_LABEL: Record<string, string> = {
  power: "力量体系",
  race: "种族",
  geo: "地理",
  rule: "规则禁忌",
  history: "历史",
};

/**
 * 「即将创建」清单。AI 花 30-60 秒生成的角色与世界规则，此前一个字都不展示就直接入库，
 * 用户只能进写作页后一个个删。后端本来就支持 selectedCharIndices / selectedRuleIndices。
 */
function CommitPreview({
  preview,
  loading,
  charPicks,
  rulePicks,
  onToggleChar,
  onToggleRule,
  disabled,
}: {
  preview: GeneratedPreview | null;
  loading: boolean;
  charPicks: boolean[];
  rulePicks: boolean[];
  onToggleChar: (i: number) => void;
  onToggleRule: (i: number) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);

  if (loading) {
    return (
      <div className="mt-5 text-[11.5px] text-text-mute">正在读取生成结果…</div>
    );
  }
  if (!preview) return null;

  const { chars, rules, outline } = preview;
  const charCount = charPicks.filter(Boolean).length;
  const ruleCount = rulePicks.filter(Boolean).length;
  const hasOutline = Boolean(outline?.act1);
  if (chars.length === 0 && rules.length === 0 && !hasOutline) return null;

  const parts: string[] = [];
  if (chars.length) parts.push(`${charCount} 个角色`);
  if (rules.length) parts.push(`${ruleCount} 条世界规则`);
  if (hasOutline) parts.push("三幕大纲");

  return (
    <div className="mt-5 rounded-xl border border-border bg-panel text-left">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-4 py-3 text-[12.5px] hover:bg-bg/60 rounded-xl transition-colors"
      >
        {open ? (
          <IconChevronDown width={13} height={13} className="text-text-mute" />
        ) : (
          <IconChevronRight width={13} height={13} className="text-text-mute" />
        )}
        <span className="font-medium">将一并创建</span>
        <span className="text-text-mute">{parts.join(" · ")}</span>
        <span className="ml-auto text-[11.5px] text-brand">
          {open ? "收起" : "查看并取舍"}
        </span>
      </button>

      {open && (
        <div className="px-4 pb-4 space-y-4">
          {chars.length > 0 && (
            <div>
              <div className="text-[11px] text-text-mute mb-1.5">角色</div>
              <div className="space-y-1.5">
                {chars.map((c, i) => (
                  <PickRow
                    key={`${c.name}-${i}`}
                    checked={charPicks[i] ?? true}
                    disabled={disabled}
                    onToggle={() => onToggleChar(i)}
                    title={c.name}
                    badge={ROLE_LABEL[c.roleType] ?? c.roleType}
                    desc={c.intro}
                  />
                ))}
              </div>
            </div>
          )}

          {rules.length > 0 && (
            <div>
              <div className="text-[11px] text-text-mute mb-1.5">世界规则</div>
              <div className="space-y-1.5">
                {rules.map((r, i) => (
                  <PickRow
                    key={`${r.title}-${i}`}
                    checked={rulePicks[i] ?? true}
                    disabled={disabled}
                    onToggle={() => onToggleRule(i)}
                    title={r.title}
                    badge={RULE_CATEGORY_LABEL[r.category] ?? r.category}
                    desc={r.summary}
                  />
                ))}
              </div>
            </div>
          )}

          {hasOutline && outline && (
            <div>
              <div className="text-[11px] text-text-mute mb-1.5">
                三幕大纲（固定创建三卷，暂不支持取舍）
              </div>
              <div className="space-y-1 text-[11.5px] text-text-soft">
                {[
                  [outline.act1Title ?? "卷一", outline.act1],
                  [outline.act2Title ?? "卷二", outline.act2],
                  [outline.act3Title ?? "卷三", outline.act3],
                ].map(([t, body], i) => (
                  <div key={i} className="leading-relaxed">
                    <span className="text-text font-medium">{t}</span>
                    <span className="text-text-mute"> · </span>
                    <span className="line-clamp-2">{body}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PickRow({
  checked,
  disabled,
  onToggle,
  title,
  badge,
  desc,
}: {
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
  title: string;
  badge: string;
  desc: string;
}) {
  return (
    <label
      className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition-colors cursor-pointer ${
        checked ? "border-brand/30 bg-brand-50/30" : "border-border bg-bg"
      } ${disabled ? "opacity-60 cursor-not-allowed" : ""}`}
    >
      <Checkbox
        checked={checked}
        disabled={disabled}
        size="sm"
        onChange={onToggle}
        className="mt-0.5"
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-[12.5px] font-medium">{title}</span>
          <span className="px-1.5 py-px rounded text-[10.5px] bg-panel text-text-mute border border-border-soft">
            {badge}
          </span>
        </div>
        <div className="text-[11.5px] text-text-mute mt-0.5 leading-relaxed line-clamp-2">
          {desc}
        </div>
      </div>
    </label>
  );
}

// ---------- 装饰 ----------
function FeatherDecor() {
  return (
    <div className="relative h-[360px] hidden lg:block">
      <div className="absolute inset-0 grid place-items-center">
        <div className="relative">
          <div
            className="absolute -inset-12 blur-2xl rounded-full"
            style={{
              background:
                "radial-gradient(closest-side, rgba(108,92,231,0.28), transparent 70%)",
            }}
          />
          <div className="relative w-48 h-48 rounded-full bg-gradient-to-br from-brand-soft via-brand-50 to-panel grid place-items-center shadow-inner">
            <IconFeather width={80} height={80} className="text-brand" />
          </div>
          <div className="absolute -bottom-3 -right-3 w-12 h-12 rounded-xl bg-panel shadow-md grid place-items-center text-brand">
            <IconSparkle width={20} height={20} />
          </div>
          <div className="absolute -top-2 -left-2 w-9 h-9 rounded-xl bg-panel shadow-md grid place-items-center text-pink-400">
            <IconWand width={16} height={16} />
          </div>
        </div>
      </div>
      <div className="absolute bottom-0 left-1/2 -translate-x-1/2 text-[11.5px] text-text-mute italic">
        「一支笔，一个世界。」
      </div>
    </div>
  );
}
