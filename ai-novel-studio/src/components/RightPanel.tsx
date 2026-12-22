"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  IconTarget,
  IconBookmark,
  IconGlobe,
  IconChart,
  IconArrowRight,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconLightning,
} from "./icons";
import { ScrollArea } from "./ui/scroll-area";
import { Checkbox } from "./ui/checkbox";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { waitForTask, type WaitTaskResult } from "@/lib/ai-task-wait";
import { formatApiError } from "@/lib/format-error";
import { chapterLabel as formatChapterLabel } from "@/lib/chapter-label";
import { SceneList } from "./SceneList";
import type { ErrorCode } from "@ai-novel/shared";
import { ARC_STAGES } from "@ai-novel/shared";
import { WorldTimeline } from "./WorldTimeline";
import {
  apiAiHistory,
  apiAiTasks,
  apiAnalyze,
  apiChapters,
  apiCharacters,
  apiForeshadows,
  apiInspirations,
  apiIssues,
  apiReports,
  apiWorldEntries,
  ApiError,
  type AnalysisReportDTO,
  type ChapterSummary,
  type CharacterSummary,
  type ConsistencyIssueDTO,
  type IssueLevel,
  type SceneSplitProposal,
  type SceneSummary,
  type WorldEntrySummary,
  type WriteContextDTO,
} from "@/lib/api";

type Tab = "context" | "people" | "settings" | "ai";

interface RightPanelProps {
  activeChapterId?: string;
  workId?: string;
  /** 当前作品章节列表（WriteShell 已持有，透传避免重复请求；用于伏笔章节定位/写作数据） */
  chapters?: ChapterSummary[];
  /** 编辑器光标处插入文本（A.1「一键插入」动作层） */
  onInsertText?: (text: string) => void;
  /** 跳到正文里的某一场（滚动 + 光标定位） */
  onJumpToScene?: (sceneId: string) => void;
  /** 应用 AI 分场建议：往正文里插 sceneBreak（位置匹配在编辑器侧算） */
  onApplySceneSplits?: (
    splits: SceneSplitProposal[],
  ) => Promise<{ inserted: number; missed: number }>;
  /** 正文里场景分隔增删后的信号：+1 时场景列表重拉 */
  sceneEpoch?: number;
  onDeleteScene?: (scene: SceneSummary) => void;
  onSceneUpdated?: () => void;
  /**
   * 光标所在的场景 id。由编辑器按文档实时算，不用 context 接口那个值——
   * 那个请求不带光标位置，服务端只能按章末算，高亮会永远钉在最后一场。
   */
  currentSceneId?: string | null;
  /** 摘要生成完成等事件的精确同步信号：+1 时上下文 Tab 立即静默重拉 */
  contextEpoch?: number;
  /** 当前章已有的目标（「设为本章目标」覆盖前的二次确认要展示它） */
  currentGoal?: string | null;
  /**
   * 写「本章目标」。必须走 WriteShell 的通道：它持有编辑器的 version 基线，
   * 右栏自己 PATCH 会让基线失配，用户接下来打的每一个字都撞乐观锁冲突。
   */
  onApplyGoal?: (goal: string) => Promise<void>;
}

const tabs: { key: Tab; label: string }[] = [
  { key: "context", label: "上下文" },
  { key: "people", label: "人物" },
  { key: "settings", label: "设定" },
  { key: "ai", label: "AI工具" },
];

export function RightPanel({
  activeChapterId,
  workId,
  chapters,
  onInsertText,
  onJumpToScene,
  onApplySceneSplits,
  onDeleteScene,
  onSceneUpdated,
  sceneEpoch,
  currentSceneId,
  contextEpoch,
  currentGoal,
  onApplyGoal,
}: RightPanelProps = {}) {
  const [tab, setTab] = useState<Tab>("context");
  const chapterId = activeChapterId || undefined;

  // 三个 Tab 都要读 chapter context，各拉各的会打三次同一个接口（它在服务端还可能
  // 顺带惰性回填章节关联，不便宜）。提到这一层拉一次，向下透传。
  const context = useWriteContext(chapterId, contextEpoch);

  // Tab 用条件渲染会在切走时卸载：正在跑的体检任务、伏笔候选、梗概结果全丢。
  // 改为「访问过就保留、非当前的隐藏」，第一次进入仍是懒加载。
  const [visited, setVisited] = useState<Tab[]>(["context"]);
  useEffect(() => {
    setVisited((v) => (v.includes(tab) ? v : [...v, tab]));
  }, [tab]);

  const openAiTools = useCallback(() => setTab("ai"), []);

  return (
    <aside className="w-[320px] bg-panel rounded-xl shadow-sm flex flex-col shrink-0 overflow-hidden pb-[10px]">
      {/* tabs */}
      <div
        className="px-4 pt-3 flex items-center gap-1 border-b border-border"
        role="tablist"
        aria-label="写作辅助面板"
      >
        {tabs.map((t) => {
          const active = t.key === tab;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`rp-tab-${t.key}`}
              aria-selected={active}
              aria-controls={`rp-panel-${t.key}`}
              onClick={() => setTab(t.key)}
              className={`px-3 py-2 text-[13px] relative whitespace-nowrap shrink-0 ${
                active ? "text-text font-medium" : "text-text-soft"
              }`}
            >
              {t.label}
              {active && (
                <span className="absolute left-2 right-2 bottom-0 h-0.5 bg-brand rounded-full" />
              )}
            </button>
          );
        })}
      </div>

      <TabPanel tab="context" active={tab === "context"} visited={visited}>
        <ContextTabContent
          chapterId={chapterId}
          workId={workId}
          chapters={chapters}
          onInsertText={onInsertText}
          onJumpToScene={onJumpToScene}
          onApplySceneSplits={onApplySceneSplits}
          onDeleteScene={onDeleteScene}
          onSceneUpdated={onSceneUpdated}
          sceneEpoch={sceneEpoch}
          currentSceneId={currentSceneId}
          context={context}
        />
      </TabPanel>
      <TabPanel tab="people" active={tab === "people"} visited={visited}>
        <PeopleTabContent
          workId={workId}
          onInsertText={onInsertText}
          context={context}
          onOpenAiTools={openAiTools}
        />
      </TabPanel>
      <TabPanel tab="settings" active={tab === "settings"} visited={visited}>
        <SettingsTabContent
          active={tab === "settings"}
          workId={workId}
          onInsertText={onInsertText}
          context={context}
        />
      </TabPanel>
      <TabPanel tab="ai" active={tab === "ai"} visited={visited}>
        <AIToolsTabContent
          active={tab === "ai"}
          activeChapterId={chapterId}
          workId={workId}
          chapters={chapters}
          context={context}
          currentGoal={currentGoal}
          onApplyGoal={onApplyGoal}
        />
      </TabPanel>
    </aside>
  );
}

function TabPanel({
  tab,
  active,
  visited,
  children,
}: {
  tab: Tab;
  active: boolean;
  visited: Tab[];
  children: React.ReactNode;
}) {
  if (!visited.includes(tab)) return null;
  return (
    <div
      id={`rp-panel-${tab}`}
      role="tabpanel"
      aria-labelledby={`rp-tab-${tab}`}
      className={active ? "flex-1 flex flex-col min-h-0" : "hidden"}
    >
      {children}
    </div>
  );
}

// ===========================================================================
// 共享数据：chapter context + 世界观条目
// ===========================================================================

type ContextStatus = "no-chapter" | "loading" | "ready" | "error";

interface WriteContextState {
  /** 与 chapterId 严格配对：切章后立刻为 null，绝不拿上一章的数据顶替 */
  ctx: WriteContextDTO | null;
  status: ContextStatus;
  /** 首屏失败的原因（status === "error" 时有值） */
  error: string | null;
  /** 后台静默刷新失败：保留上一次成功的内容，只在顶部挂角标 */
  syncFailed: boolean;
  reload: () => void;
}

function useWriteContext(
  chapterId: string | undefined,
  contextEpoch: number | undefined,
): WriteContextState {
  const [ctx, setCtx] = useState<WriteContextDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncFailed, setSyncFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  /** 已经成功加载过的章节 id：用来区分"首屏失败"和"静默刷新失败" */
  const loadedIdRef = useRef<string | null>(null);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  // 切章先清空。留着旧 ctx 会让右栏在新章加载的几百毫秒里完整展示上一章的
  // 章号 / 出场人物 / 伏笔，用户很容易当成本章的。
  useEffect(() => {
    setCtx(null);
    setError(null);
    setSyncFailed(false);
    loadedIdRef.current = null;
  }, [chapterId]);

  useEffect(() => {
    if (!chapterId) return;
    let alive = true;
    apiAiTasks
      .context(chapterId)
      .then((c) => {
        if (!alive) return;
        loadedIdRef.current = chapterId;
        setCtx(c);
        setError(null);
        setSyncFailed(false);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        // 首屏失败要一直留在屏幕上（配重试按钮）；只有已经有内容时才降级成角标，
        // 否则轮询一到就把错误抹掉，面板变成永久空白。
        if (loadedIdRef.current !== chapterId) {
          setError(formatApiError(e, { fallback: "上下文加载失败" }));
        } else {
          setSyncFailed(true);
        }
      });
    return () => {
      alive = false;
    };
  }, [chapterId, nonce]);

  // 45s 兜底轮询；后台标签页不打接口
  useEffect(() => {
    if (!chapterId) return;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNonce((n) => n + 1);
    }, 45_000);
    return () => clearInterval(id);
  }, [chapterId]);

  // 摘要生成完成等精确信号 → 立即同步（首帧不触发）
  const epochRef = useRef(contextEpoch);
  useEffect(() => {
    if (epochRef.current === contextEpoch) return;
    epochRef.current = contextEpoch;
    setNonce((n) => n + 1);
  }, [contextEpoch]);

  const status: ContextStatus = !chapterId
    ? "no-chapter"
    : ctx
      ? "ready"
      : error
        ? "error"
        : "loading";

  return { ctx, status, error, syncFailed, reload };
}

interface WorldEntriesState {
  items: WorldEntrySummary[] | null;
  error: string | null;
  reload: () => void;
}

function useWorldEntries(workId: string | undefined): WorldEntriesState {
  const [items, setItems] = useState<WorldEntrySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!workId) {
      setItems([]);
      return;
    }
    let alive = true;
    setError(null);
    apiWorldEntries
      .list(workId)
      .then((rs) => alive && setItems(rs))
      .catch((e: unknown) => {
        if (!alive) return;
        setItems(null);
        setError(formatApiError(e, { fallback: "世界观条目加载失败" }));
      });
    return () => {
      alive = false;
    };
  }, [workId, nonce]);

  return { items, error, reload };
}

// ===========================================================================
// 上下文 Tab
// ===========================================================================

type ForeshadowOp =
  | { state: "pending" }
  | { state: "error"; message: string };

function ContextTabContent({
  chapterId,
  workId,
  chapters,
  onInsertText,
  onJumpToScene,
  onApplySceneSplits,
  onDeleteScene,
  onSceneUpdated,
  sceneEpoch,
  currentSceneId,
  context,
}: {
  chapterId?: string;
  workId?: string;
  chapters?: ChapterSummary[];
  onInsertText?: (text: string) => void;
  onJumpToScene?: (sceneId: string) => void;
  onApplySceneSplits?: (
    splits: SceneSplitProposal[],
  ) => Promise<{ inserted: number; missed: number }>;
  sceneEpoch?: number;
  onDeleteScene?: (scene: SceneSummary) => void;
  onSceneUpdated?: () => void;
  currentSceneId?: string | null;
  context: WriteContextState;
}) {
  const { ctx, status, error, syncFailed, reload } = context;
  const [resolvedFores, setResolvedFores] = useState<Set<string>>(new Set());
  const [foreOps, setForeOps] = useState<Record<string, ForeshadowOp>>({});
  /** 正在等第二次点击确认回收的那条伏笔 */
  const [confirmResolveId, setConfirmResolveId] = useState<string | null>(null);

  // 伏笔「标记回收」（plantedAt / resolvedAt 存的都是章节 id）
  const resolveForeshadow = async (id: string) => {
    if (foreOps[id]?.state === "pending") return;
    setForeOps((s) => ({ ...s, [id]: { state: "pending" } }));
    try {
      await apiForeshadows.update(id, {
        status: "resolved",
        ...(chapterId ? { resolvedAt: chapterId } : {}),
      });
      setResolvedFores((s) => new Set(s).add(id));
      setForeOps((s) => {
        const next = { ...s };
        delete next[id];
        return next;
      });
    } catch (e) {
      setForeOps((s) => ({
        ...s,
        [id]: {
          state: "error",
          message: formatApiError(e, { fallback: "回收失败" }),
        },
      }));
    }
  };

  const chapterLabel = (chapterRef: string | null): string | null => {
    if (!chapterRef || !chapters) return null;
    const c = chapters.find((x) => x.id === chapterRef);
    return c ? `第${c.number}章` : null;
  };

  if (status === "no-chapter") {
    return (
      <ScrollArea className="flex-1" viewportClassName="p-3">
        <div className="text-[12.5px] text-text-mute py-8 text-center">
          选中一章后查看上下文
        </div>
      </ScrollArea>
    );
  }
  if (status === "loading") {
    return (
      <ScrollArea className="flex-1" viewportClassName="p-3">
        <div className="text-[12.5px] text-text-mute py-8 text-center">
          加载中…
        </div>
      </ScrollArea>
    );
  }
  if (status === "error" || !ctx) {
    return (
      <ScrollArea className="flex-1" viewportClassName="p-3">
        <div className="py-8 flex flex-col items-center gap-2 px-4 text-center">
          <span className="text-[12.5px] text-danger">
            {error ?? "上下文加载失败"}
          </span>
          <button
            type="button"
            onClick={reload}
            className="h-7 px-3 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors"
          >
            重试
          </button>
        </div>
      </ScrollArea>
    );
  }

  // 上下文接口 45s 才拉一次，字数会一直停在旧值（AI 写完 200 字这里还是 0）。
  // chapters 列表每次保存都更新，优先用它
  const wordCount =
    chapters?.find((c) => c.id === ctx.chapter.id)?.wordCount ?? ctx.chapter.wordCount;
  const goal = ctx.chapter.goal;
  const openFores = ctx.openForeshadows.filter((f) => !resolvedFores.has(f.id));

  return (
    <ScrollArea className="flex-1" viewportClassName="p-3">
      <div className="space-y-3">
        {syncFailed && (
          <div className="flex items-center gap-2 text-[11px] text-warn bg-warn/10 rounded-md px-2 py-1">
            <span className="flex-1">
              自动同步失败，以下是上一次成功获取的内容
            </span>
            <button
              type="button"
              onClick={reload}
              className="shrink-0 underline hover:no-underline"
            >
              重试
            </button>
          </div>
        )}

        {/* 当前章 */}
        <Section
          icon={<IconTarget width={14} height={14} className="text-brand" />}
          title={formatChapterLabel(ctx.chapter.number, ctx.chapter.title)}
        >
          <div className="text-[12.5px] space-y-1.5">
            <KV label="字数" value={`${wordCount.toLocaleString()} 字`} />
            <KV label="章目标" value={goal || <span className="text-text-mute">未设</span>} />
          </div>
        </Section>

        {/*
          场景 —— 小说真正的最小叙事单位。
          放在「当前章」下面：作者的注意力顺序是 章 → 本章分几场 → 我在哪一场。
        */}
        <Section
          icon={<IconTarget width={14} height={14} className="text-teal-500" />}
          title="本章场景"
          badge={ctx.currentScene ? String(ctx.currentScene.total) : undefined}
        >
          <SceneList
            chapterId={chapterId}
            workId={workId}
            currentSceneId={currentSceneId ?? ctx.currentScene?.id ?? null}
            epoch={sceneEpoch}
            onJumpToScene={onJumpToScene}
            onApplySceneSplits={onApplySceneSplits}
            onDeleteScene={onDeleteScene}
            onSceneUpdated={onSceneUpdated}
          />
        </Section>

        {/* 故事五字段 */}
        <Section
          icon={<IconLightning width={14} height={14} className="text-brand" />}
          title="故事内核"
        >
          <div className="text-[12.5px] space-y-1.5">
            {ctx.core.desire && <KV label="欲望" value={ctx.core.desire} />}
            {ctx.core.obstacle && <KV label="阻碍" value={ctx.core.obstacle} />}
            {ctx.core.flaw && <KV label="缺陷" value={ctx.core.flaw} />}
            {ctx.core.conflict && <KV label="冲突" value={ctx.core.conflict} />}
            {ctx.core.cost && <KV label="代价" value={ctx.core.cost} />}
            {!ctx.core.desire &&
              !ctx.core.obstacle &&
              !ctx.core.flaw &&
              !ctx.core.conflict &&
              !ctx.core.cost && (
                <div className="text-text-mute">
                  尚未设置故事内核，去{" "}
                  {workId ? (
                    <Link
                      href={`/compose?work=${workId}`}
                      className="text-brand hover:underline"
                    >
                      构思页
                    </Link>
                  ) : (
                    "构思页"
                  )}{" "}
                  完善
                </div>
              )}
          </div>
        </Section>

        {/* 主要人物 */}
        <Section
          icon={
            <span className="w-3.5 h-3.5 rounded-full bg-brand grid place-items-center text-white text-[9px]">
              人
            </span>
          }
          title={ctx.charactersFallback ? "主要人物" : "本章出场人物"}
          badge={ctx.characters.length > 0 ? String(ctx.characters.length) : undefined}
        >
          {ctx.charactersFallback && (
            <div className="text-[11px] text-text-mute mb-2">
              本章正文未识别到出场角色，以下为作品主要角色
            </div>
          )}
          {ctx.characters.length === 0 ? (
            <div className="text-[12.5px] text-text-mute">
              本章未识别到出场角色
            </div>
          ) : (
            <ul className="space-y-2.5">
              {ctx.characters.map((c) => (
                <li key={c.id} className="text-[12.5px] space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium text-text">{c.name}</span>
                    <span className="px-1.5 py-0 rounded text-[10px] bg-bg text-text-soft">
                      {ROLE_LABEL[c.roleType] ?? c.roleType}
                    </span>
                  </div>
                  {c.intro && (
                    <div className="text-text-soft leading-relaxed line-clamp-2">
                      {c.intro}
                    </div>
                  )}
                  {c.desire && (
                    <div className="text-text-mute text-[11.5px]">
                      目标：{c.desire}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* 世界规则 */}
        <Section
          icon={<IconGlobe width={14} height={14} className="text-blue-500" />}
          title="世界规则"
          badge={ctx.worldRules.length > 0 ? String(ctx.worldRules.length) : undefined}
          action={
            workId ? (
              <Link
                href={`/world?work=${workId}`}
                className="text-[11px] text-text-mute hover:text-brand transition-colors"
              >
                查看全部 →
              </Link>
            ) : undefined
          }
        >
          {ctx.worldRules.length === 0 ? (
            <div className="text-[12.5px] text-text-mute">
              本章未匹配到世界规则
              {workId && (
                <>
                  ，可到{" "}
                  <Link
                    href={`/world?work=${workId}`}
                    className="text-brand hover:underline"
                  >
                    世界观
                  </Link>{" "}
                  补一条
                </>
              )}
            </div>
          ) : (
            <>
              {ctx.worldRulesFallback && (
                <div className="text-[11px] text-text-mute mb-2">
                  本章正文未匹配到关联规则，以下为作品置顶规则
                </div>
              )}
              <ul className="space-y-2 text-[12.5px]">
                {ctx.worldRules.map((r) => (
                  <li key={r.id}>
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-text">{r.title}</span>
                      <span className="px-1.5 py-0 rounded text-[10px] bg-bg text-text-soft">
                        {WORLD_LABEL[r.category] ?? r.category}
                      </span>
                    </div>
                    {r.summary && (
                      <div className="text-text-soft leading-relaxed line-clamp-2">
                        {r.summary}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>

        {/* 未回收伏笔 */}
        <Section
          icon={<IconBookmark width={14} height={14} className="text-pink-500" />}
          title="未回收伏笔"
          badge={openFores.length > 0 ? String(openFores.length) : undefined}
        >
          {openFores.length === 0 ? (
            <div className="text-[12.5px] text-text-mute">无</div>
          ) : (
            <ul className="space-y-1.5 text-[12.5px]">
              {openFores.map((f) => {
                const planted = chapterLabel(f.plantedAt);
                const op = foreOps[f.id];
                return (
                  <li key={f.id} className="group/fore">
                    <div className="flex gap-2 text-text-soft">
                      <span className="w-1 h-1 mt-1.5 rounded-full bg-pink-400 shrink-0" />
                      <span className="flex-1">
                        {f.title}
                        {f.importance >= 3 && (
                          <span className="ml-1.5 text-[10px] text-warn">★</span>
                        )}
                        {planted && workId && (
                          <Link
                            href={`/write?work=${workId}&chapter=${f.plantedAt}`}
                            className="ml-1.5 text-[10px] text-text-mute hover:text-brand"
                          >
                            {planted} 埋
                          </Link>
                        )}
                      </span>
                      <button
                        onClick={() => {
                          // 悬停即现的小按钮 + 不可撤销的状态变更 = 迟早误点。
                          // 第一下只把按钮换成"确认回收？"，第二下才真的写。
                          if (confirmResolveId !== f.id) {
                            setConfirmResolveId(f.id);
                            return;
                          }
                          setConfirmResolveId(null);
                          void resolveForeshadow(f.id);
                        }}
                        onBlur={() =>
                          setConfirmResolveId((id) => (id === f.id ? null : id))
                        }
                        disabled={op?.state === "pending"}
                        title={
                          op?.state === "error"
                            ? op.message
                            : confirmResolveId === f.id
                              ? "再点一次确认"
                              : "标记为已回收（记在当前章）"
                        }
                        className={`shrink-0 text-[10.5px] px-1.5 rounded transition-all disabled:opacity-60 ${
                          op?.state === "error"
                            ? "text-danger opacity-100"
                            : "text-text-mute opacity-0 group-hover/fore:opacity-100 hover:bg-success/15 hover:text-success"
                        } ${op?.state === "pending" ? "opacity-100" : ""}`}
                      >
                        {op?.state === "pending"
                          ? "回收中…"
                          : op?.state === "error"
                            ? "重试"
                            : confirmResolveId === f.id
                              ? "确认回收？"
                              : "回收 ✓"}
                      </button>
                    </div>
                    {op?.state === "error" && (
                      <div className="ml-3 text-[10.5px] text-danger">
                        {op.message}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        {/* 前 3 章 summary */}
        <Section
          icon={<IconChart width={14} height={14} className="text-green-500" />}
          title="前文摘要"
        >
          {ctx.prevSummaries.length === 0 ? (
            <div className="text-[12.5px] text-text-mute">这是第一章</div>
          ) : (
            <ul className="space-y-2 text-[12.5px]">
              {ctx.prevSummaries.map((p) => (
                <li key={p.chapterId}>
                  <div className="font-medium text-text flex items-center gap-1.5">
                    <span>
                      {formatChapterLabel(p.number, p.title)}
                    </span>
                    {p.stale && (
                      <span
                        className="text-[10px] px-1.5 py-px rounded bg-warn/10 text-warn shrink-0"
                        title="该章正文改过，摘要还是旧版。打开该章点标题栏「摘要需更新」重新生成。"
                      >
                        已过期
                      </span>
                    )}
                  </div>
                  {p.summary ? (
                    <div
                      className={`leading-relaxed ${p.stale ? "text-text-mute" : "text-text-soft"}`}
                    >
                      {p.summary}
                    </div>
                  ) : (
                    <div className="text-text-mute">
                      暂无摘要（打开该章，点标题栏「生成摘要」）
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* §3.3 写作数据：本章进度 + 全书字数分布 */}
        {chapters && chapters.length > 0 && (
          <Section
            icon={<IconChart width={14} height={14} className="text-brand" />}
            title="写作数据"
            action={
              workId ? (
                <Link
                  href={`/analyze?work=${workId}`}
                  className="text-[11px] text-text-mute hover:text-brand transition-colors"
                >
                  更多分析 →
                </Link>
              ) : undefined
            }
          >
            <WritingStats chapters={chapters} currentChapterId={chapterId} />
          </Section>
        )}

        {/* C.1 灵感库折叠区：本作品灵感一键插回正文 */}
        {workId && (
          <InspirationSection
            workId={workId}
            chapterId={chapterId}
            onInsertText={onInsertText}
          />
        )}

        {/* M7.4c 风格素材（会注入续写 prompt 作笔法参考） */}
        {ctx.materials && ctx.materials.length > 0 && (
          <Section
            icon={
              <IconLightning width={14} height={14} className="text-amber-500" />
            }
            title="风格素材"
            badge={String(ctx.materials.length)}
          >
            <ul className="space-y-1.5 text-[12.5px]">
              {ctx.materials.map((m) => (
                <li key={m.id}>
                  <div className="flex items-center gap-1.5 font-medium text-text">
                    {m.title}
                    <span className="px-1.5 py-0 rounded text-[10px] bg-bg text-text-soft">
                      {MATERIAL_LABEL[m.kind] ?? m.kind}
                    </span>
                  </div>
                  <div className="text-text-soft leading-relaxed line-clamp-2">
                    {m.content}
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-1.5 text-[11px] text-text-mute">
              AI 续写时作为笔法参考注入
            </div>
          </Section>
        )}
      </div>
    </ScrollArea>
  );
}

const MATERIAL_LABEL: Record<string, string> = {
  scene: "场景",
  prop: "道具",
  dialog: "台词",
};

/** AI 工具 Tab 的任务按钮：active（进行中）时脉冲 spinner + 蓝边，让"后台在跑"可见 */
function AIToolButton({
  title,
  desc,
  active,
  disabled,
  hint,
  onClick,
}: {
  title: string;
  desc: string;
  active: boolean;
  disabled: boolean;
  /** disabled 时说明为什么不能点 */
  hint?: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={disabled ? hint : undefined}
      className={`w-full flex items-center gap-2 p-2 rounded-md border transition-colors text-left ${
        active
          ? "border-brand bg-brand-soft/30"
          : "border-border hover:border-brand hover:bg-brand-soft/20 disabled:opacity-50 disabled:hover:border-border disabled:hover:bg-transparent"
      }`}
    >
      <div className="flex-1 min-w-0">
        <div
          className={`text-[12.5px] font-medium ${active ? "text-brand" : "text-text"}`}
        >
          {title}
        </div>
        <div className="text-[11px] text-text-mute truncate">
          {disabled && hint ? hint : desc}
        </div>
      </div>
      {active ? (
        <span className="w-3 h-3 rounded-full border-2 border-brand border-t-transparent animate-spin shrink-0" />
      ) : (
        <IconArrowRight
          width={12}
          height={12}
          className="text-text-mute shrink-0"
        />
      )}
    </button>
  );
}

/** C.1 灵感库折叠区：本作品未用灵感，点击插入光标处并标记已用 */
function InspirationSection({
  workId,
  chapterId,
  onInsertText,
}: {
  workId: string;
  chapterId?: string;
  onInsertText?: (text: string) => void;
}) {
  const [items, setItems] = useState<
    Array<{ id: string; title: string; content: string; status: string }> | null
  >(null);
  /** 后端返回的未用灵感总数——列表只取前 10 条，徽标不能拿 items.length 冒充 */
  const [total, setTotal] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [insertedId, setInsertedId] = useState<string | null>(null);
  const [markFailedId, setMarkFailedId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    // 只取 unused：已归档的灵感不该在写作面板里被"一键插入"
    apiInspirations
      .list({ workId, status: "unused", limit: 10 })
      .then((r) => {
        if (!alive) return;
        setItems(
          r.items.map((i) => ({
            id: i.id,
            title: i.title,
            content: i.content,
            status: i.status,
          })),
        );
        setTotal(r.total);
        setLoadError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setItems(null);
        setLoadError(formatApiError(e, { fallback: "灵感库加载失败" }));
      });
    return () => {
      alive = false;
    };
  }, [workId]);

  if (loadError) {
    return (
      <Section
        icon={<IconLightning width={14} height={14} className="text-purple-500" />}
        title="灵感库"
      >
        <div className="text-[11.5px] text-danger">{loadError}</div>
      </Section>
    );
  }
  if (!items || items.length === 0) return null;

  const insert = (item: { id: string; content: string }) => {
    if (!onInsertText) return;
    onInsertText(item.content);
    setInsertedId(item.id);
    setMarkFailedId(null);
    setTimeout(() => setInsertedId(null), 1200);
    if (chapterId) {
      void apiInspirations
        .markUsed(item.id, chapterId)
        .then(() => {
          setItems((cur) =>
            cur
              ? cur.map((i) => (i.id === item.id ? { ...i, status: "used" } : i))
              : cur,
          );
        })
        .catch(() => setMarkFailedId(item.id));
    }
  };

  return (
    <Section
      icon={<IconLightning width={14} height={14} className="text-purple-500" />}
      title="灵感库"
      badge={String(total)}
      action={
        <div className="flex items-center gap-2">
          <button
            onClick={() => setOpen((v) => !v)}
            className="text-[11px] text-text-mute hover:text-brand transition-colors"
          >
            {open ? "收起" : "展开"}
          </button>
          <Link
            href={`/inspire?work=${workId}`}
            className="text-[11px] text-text-mute hover:text-brand transition-colors"
          >
            全部 →
          </Link>
        </div>
      }
    >
      {!open ? (
        <div className="text-[11.5px] text-text-mute">
          {total} 条未用灵感，点「展开」一键插回正文
        </div>
      ) : (
        <>
          <ul className="space-y-1.5 text-[12px]">
            {items.map((i) => (
              <li key={i.id} className="flex items-start gap-1.5 group/ins">
                <span className="flex-1 min-w-0">
                  <span className="text-text font-medium">
                    {i.title.length > 18 ? i.title.slice(0, 18) + "…" : i.title}
                  </span>
                  {i.status === "used" && (
                    <span className="ml-1 text-[10px] text-text-mute">已用</span>
                  )}
                  {markFailedId === i.id && (
                    <span className="ml-1 text-[10px] text-warn">
                      已插入，但未能标记已用
                    </span>
                  )}
                  <span className="block text-text-mute text-[11px] line-clamp-1">
                    {i.content}
                  </span>
                </span>
                <button
                  onClick={() => insert(i)}
                  disabled={!onInsertText}
                  title={onInsertText ? "在光标处插入" : "编辑器未就绪"}
                  className="shrink-0 text-[10.5px] px-1.5 py-0.5 rounded border border-border text-text-soft opacity-0 group-hover/ins:opacity-100 hover:text-brand hover:border-brand transition-all disabled:opacity-30"
                >
                  {insertedId === i.id ? "✓" : "插入"}
                </button>
              </li>
            ))}
          </ul>
          {total > items.length && (
            <Link
              href={`/inspire?work=${workId}`}
              className="mt-1.5 block text-[11px] text-text-mute hover:text-brand transition-colors"
            >
              查看全部 {total} 条 →
            </Link>
          )}
        </>
      )}
    </Section>
  );
}

/** §3.3 写作数据：全书各章字数 mini 柱状图（SVG 自绘，当前章高亮） */
function WritingStats({
  chapters,
  currentChapterId,
}: {
  chapters: ChapterSummary[];
  currentChapterId?: string;
}) {
  const sorted = [...chapters].sort((a, b) => a.order - b.order).slice(-40);
  const max = Math.max(1, ...sorted.map((c) => c.wordCount));
  const total = chapters.reduce((s, c) => s + c.wordCount, 0);
  const W = 280;
  const H = 56;
  const gap = 2;
  const bw = Math.max(2, (W - gap * (sorted.length - 1)) / sorted.length);

  return (
    <div className="space-y-2">
      <div className="flex items-baseline gap-3 text-[12.5px]">
        <span className="text-text font-semibold">
          {total.toLocaleString()}
        </span>
        <span className="text-[11px] text-text-mute">全书字数</span>
        <span className="ml-auto text-[11px] text-text-mute">
          {chapters.length} 章 · 均 {Math.round(total / Math.max(1, chapters.length)).toLocaleString()} 字
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
        {sorted.map((c, i) => {
          const h = Math.max(2, (c.wordCount / max) * (H - 4));
          const isCurrent = c.id === currentChapterId;
          return (
            <rect
              key={c.id}
              x={i * (bw + gap)}
              y={H - h}
              width={bw}
              height={h}
              rx={1.5}
              fill={isCurrent ? "#6c5ce7" : "#d9d6f2"}
            >
              <title>{`${formatChapterLabel(c.number, c.title)}：${c.wordCount.toLocaleString()} 字`}</title>
            </rect>
          );
        })}
      </svg>
      <div className="text-[10.5px] text-text-mute">
        近 {sorted.length} 章字数分布（紫色 = 当前章）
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
  other: "配角",
};
const WORLD_LABEL: Record<string, string> = {
  power: "力量",
  race: "种族",
  geo: "地理",
  rule: "规则",
  history: "历史",
};

// ===========================================================================
// 人物 Tab
// ===========================================================================

type PeopleFilter = "in-chapter" | "hero" | "ally" | "villain" | "all";

const peopleFilters: { key: PeopleFilter; label: string }[] = [
  { key: "in-chapter", label: "本章相关" },
  { key: "hero", label: "主角线" },
  { key: "ally", label: "配角" },
  { key: "villain", label: "反派" },
  { key: "all", label: "全部" },
];

/** 角色卡用的渐变色 — 按 roleType 决定，避免后端无 color 字段时空白 */
const ROLE_GRADIENT: Record<string, string> = {
  hero: "from-purple-300 to-pink-300",
  heroine: "from-pink-200 to-purple-200",
  villain: "from-red-300 to-rose-300",
  ally: "from-blue-200 to-cyan-200",
  mystery: "from-slate-400 to-slate-600",
  other: "from-emerald-200 to-teal-200",
};
const ROLE_TAG_COLOR: Record<string, string> = {
  hero: "bg-warn/10 text-warn",
  heroine: "bg-pink-100 text-pink-500",
  villain: "bg-danger/10 text-danger",
  ally: "bg-blue-100 text-blue-500",
  mystery: "bg-slate-200 text-slate-700",
  other: "bg-bg text-text-soft",
};

function PeopleTabContent({
  workId,
  onInsertText,
  context,
  onOpenAiTools,
}: {
  workId?: string;
  onInsertText?: (text: string) => void;
  context: WriteContextState;
  onOpenAiTools: () => void;
}) {
  const [filter, setFilter] = useState<PeopleFilter>("in-chapter");
  const [keyword, setKeyword] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [items, setItems] = useState<CharacterSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const { ctx, status: ctxStatus } = context;
  // 后端在本章没识别到出场角色时会兜底返回主角/女主/反派。把兜底数据打上「本章」
  // 标签就是假信息，这里跟着标记走，与上下文 Tab 保持同一套说法。
  const fallback = !!ctx?.charactersFallback;
  const inChapterIds = useMemo(
    () => (ctx ? new Set(ctx.characters.map((c) => c.id)) : null),
    [ctx],
  );

  // 拉作品所有人物（一次性，列表通常 < 20）
  useEffect(() => {
    if (!workId) {
      setItems([]);
      return;
    }
    let alive = true;
    setError(null);
    apiCharacters
      .list(workId)
      .then((rs) => alive && setItems(rs))
      .catch((e: unknown) => {
        if (!alive) return;
        setItems(null);
        setError(formatApiError(e, { fallback: "人物加载失败" }));
      });
    return () => {
      alive = false;
    };
  }, [workId, reloadTick]);

  const list = useMemo(() => {
    if (!items) return [];
    let arr = items;
    if (filter === "in-chapter") {
      if (!inChapterIds) return [];
      arr = arr.filter((c) => inChapterIds.has(c.id));
    } else if (filter === "hero") {
      arr = arr.filter(
        (c) => c.roleType === "hero" || c.roleType === "heroine",
      );
    } else if (filter === "ally") {
      arr = arr.filter((c) => c.roleType === "ally" || c.roleType === "other");
    } else if (filter === "villain") {
      arr = arr.filter(
        (c) => c.roleType === "villain" || c.roleType === "mystery",
      );
    }
    if (keyword.trim()) {
      const q = keyword.trim().toLowerCase();
      arr = arr.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.aliases.some((a) => a.toLowerCase().includes(q)),
      );
    }
    return arr;
  }, [items, filter, keyword, inChapterIds]);

  const toggle = (id: string) =>
    setExpanded((s) => ({ ...s, [id]: !s[id] }));

  if (error) {
    return (
      <div className="px-4 py-6 flex flex-col items-center gap-2 text-center">
        <span className="text-[12.5px] text-danger">{error}</span>
        <button
          type="button"
          onClick={() => setReloadTick((t) => t + 1)}
          className="h-7 px-3 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors"
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* 搜索框 */}
      <div className="px-3 pt-3">
        <div className="flex items-center gap-2 px-3 h-9 bg-bg rounded-lg border border-transparent focus-within:border-brand focus-within:bg-panel transition-colors">
          <SearchIcon />
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索人物 / 别名…"
            className="flex-1 bg-transparent outline-none text-[12.5px] placeholder:text-text-mute"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword("")}
              aria-label="清除搜索"
              className="shrink-0 w-4 h-4 grid place-items-center rounded-full text-text-mute hover:bg-border hover:text-text text-[11px] leading-none"
            >
              ×
            </button>
          )}
        </div>
      </div>

      {/* 筛选 chips */}
      <div className="px-3 pt-2.5 flex flex-wrap items-center gap-1.5">
        {peopleFilters.map((f) => {
          const active = filter === f.key;
          const label =
            f.key === "in-chapter" && fallback ? "主要角色" : f.label;
          return (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`px-2.5 h-6 rounded-full text-[11.5px] transition-colors ${
                active
                  ? "bg-brand-soft text-brand font-medium"
                  : "bg-bg text-text-soft hover:text-text"
              }`}
            >
              {label}
            </button>
          );
        })}
        {keyword.trim() && (
          <span className="ml-auto text-[11px] text-text-mute">
            匹配 {list.length} 人
          </span>
        )}
      </div>

      {filter === "in-chapter" && fallback && (
        <div className="px-3 pt-2 text-[11px] text-text-mute leading-relaxed">
          本章正文未识别到出场角色，以下为作品主要角色。在角色卡「别名」里补上文中的简称可提高识别率。
        </div>
      )}

      {/* 列表 */}
      <ScrollArea className="flex-1 mt-2" viewportClassName="px-3 pb-3">
        {items === null ? (
          <PeopleSkeleton />
        ) : list.length === 0 ? (
          <PeopleEmptyState
            filter={filter}
            hasAny={items.length > 0}
            hasKeyword={!!keyword.trim()}
            ctxStatus={ctxStatus}
            onRetryContext={context.reload}
          />
        ) : (
          <ul className="space-y-2">
            {list.map((c) => (
              <PersonCard
                key={c.id}
                character={c}
                workId={workId}
                expanded={!!expanded[c.id]}
                onToggle={() => toggle(c.id)}
                inChapter={inChapterIds?.has(c.id) ?? false}
                inChapterIsFallback={fallback}
                onInsertText={onInsertText}
                onOpenAiTools={onOpenAiTools}
              />
            ))}
          </ul>
        )}
      </ScrollArea>

      <div className="px-3 pb-1 pt-2 border-t border-border-soft">
        <Link
          href={workId ? `/characters?work=${workId}` : "/people"}
          className="w-full flex items-center justify-center gap-1.5 h-8 rounded-md text-[12.5px] text-text-soft hover:bg-bg hover:text-brand transition-colors"
        >
          <IconPlus width={12} height={12} />
          去人物页新建 / 管理
        </Link>
      </div>
    </div>
  );
}

function PersonCard({
  character,
  workId,
  expanded,
  onToggle,
  inChapter,
  inChapterIsFallback,
  onInsertText,
  onOpenAiTools,
}: {
  character: CharacterSummary;
  workId?: string;
  expanded: boolean;
  onToggle: () => void;
  inChapter: boolean;
  inChapterIsFallback: boolean;
  onInsertText?: (text: string) => void;
  onOpenAiTools: () => void;
}) {
  const gradient = ROLE_GRADIENT[character.roleType] ?? ROLE_GRADIENT.other;
  const tagColor = ROLE_TAG_COLOR[character.roleType] ?? ROLE_TAG_COLOR.other;
  const tagLabel = ROLE_LABEL[character.roleType] ?? "配角";
  const [checkState, setCheckState] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | {
        kind: "done";
        issues: ConsistencyIssueDTO[];
        /** 全书体检报告的时间；null = 这本书从来没体检过 */
        reportAt: string | null;
      }
    | { kind: "error"; message: string }
  >({ kind: "idle" });
  const [inserted, setInserted] = useState(false);

  /**
   * 这里只是读已有记录：consistency_character 只由全文体检编排产出，没有单角色触发入口。
   * 所以必须把"没测过"和"测过没问题"分开说，否则等于给用户一个假的安全承诺。
   */
  const loadIssues = async () => {
    if (!workId || checkState.kind === "loading") return;
    setCheckState({ kind: "loading" });
    try {
      const [issues, report] = await Promise.all([
        apiIssues.listByWork(workId, {
          scope: "character",
          scopeId: character.id,
          resolved: false,
        }),
        apiReports.latest(workId),
      ]);
      setCheckState({
        kind: "done",
        issues,
        reportAt: report?.generatedAt ?? null,
      });
    } catch (e) {
      setCheckState({
        kind: "error",
        message: formatApiError(e, { fallback: "查询失败" }),
      });
    }
  };

  const insertName = () => {
    onInsertText?.(character.name);
    setInserted(true);
    setTimeout(() => setInserted(false), 1200);
  };

  return (
    <li className="border border-border rounded-lg bg-panel overflow-hidden">
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-2.5 p-2.5 hover:bg-bg/40 transition-colors text-left"
      >
        <div
          className={`w-9 h-9 rounded-lg bg-gradient-to-br ${gradient} grid place-items-center text-white text-[13px] font-semibold drop-shadow-sm shrink-0`}
        >
          {character.name.charAt(0)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-medium text-text truncate">
              {character.name}
            </span>
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded ${tagColor} shrink-0`}
            >
              {tagLabel}
            </span>
            {inChapter && (
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                  inChapterIsFallback
                    ? "bg-bg text-text-mute"
                    : "bg-brand-soft text-brand"
                }`}
                title={
                  inChapterIsFallback
                    ? "本章正文未识别到出场角色，这是作品主要角色"
                    : "本章正文中出现过"
                }
              >
                {inChapterIsFallback ? "主要" : "本章"}
              </span>
            )}
          </div>
          <div className="text-[11px] text-text-mute truncate">
            {character.aliases.length > 0
              ? `又名：${character.aliases.join(" / ")}`
              : character.intro?.slice(0, 24) ?? "—"}
          </div>
        </div>
        <span className="shrink-0 text-text-mute">
          {expanded ? (
            <IconChevronDown width={14} height={14} />
          ) : (
            <IconChevronRight width={14} height={14} />
          )}
        </span>
      </button>

      {expanded && (
        <div className="px-2.5 pb-2.5 pt-1 space-y-2 border-t border-border-soft">
          <div className="grid grid-cols-[44px_1fr] gap-y-1 gap-x-2 text-[11.5px] pt-1.5">
            {character.intro && (
              <>
                <span className="text-text-mute">简介</span>
                <span className="text-text-soft leading-relaxed">
                  {character.intro}
                </span>
              </>
            )}
            {character.desire && (
              <>
                <span className="text-text-mute">欲求</span>
                <span className="text-text-soft leading-relaxed">
                  {character.desire}
                </span>
              </>
            )}
            {character.flaw && (
              <>
                <span className="text-text-mute">缺陷</span>
                <span className="text-text-soft leading-relaxed">
                  {character.flaw}
                </span>
              </>
            )}
            {character.arc && (
              <>
                <span className="text-text-mute">弧光</span>
                <span className="text-text-soft leading-relaxed">
                  {character.arc}
                </span>
              </>
            )}
            {(character.arcAsOfChapter != null || character.arcEditedAt) && (
              <>
                <span className="text-text-mute">现状</span>
                <span className="text-text-soft leading-relaxed">
                  {ARC_STAGES[Math.min(Math.max(character.arcStage, 0), ARC_STAGES.length - 1)]}
                  {" · "}
                  {character.arcProgress}%
                  {character.currentEmotion && ` · ${character.currentEmotion}`}
                  {character.arcAsOfChapter != null && !character.arcEditedAt && (
                    <span className="text-text-mute">（截至第 {character.arcAsOfChapter} 章）</span>
                  )}
                  {character.recentChange && (
                    <span className="block text-text-mute">{character.recentChange}</span>
                  )}
                </span>
              </>
            )}
            {!character.intro && !character.desire && !character.flaw && !character.arc && (
              <span className="col-span-2 text-text-mute italic">
                暂无设定，前往「构思 → 人物」补充。
              </span>
            )}
          </div>

          {/* A.1.1 动作层：查看详情 / 插入到正文 / 查看一致性问题 */}
          <div className="flex items-center gap-1.5 pt-1">
            <Link
              href={
                workId
                  ? `/characters?work=${workId}&active=${character.id}`
                  : "/people"
              }
              className="flex-1 h-7 grid place-items-center rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors"
            >
              查看详情
            </Link>
            <button
              onClick={insertName}
              disabled={!onInsertText}
              title={onInsertText ? "在光标处插入人名" : "编辑器未就绪"}
              className="flex-1 h-7 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors disabled:opacity-50"
            >
              {inserted ? "✓ 已插入" : "插入正文"}
            </button>
            <button
              onClick={() => void loadIssues()}
              disabled={!workId || checkState.kind === "loading"}
              title="读取全文体检产出的该角色一致性问题（不会触发新的检查）"
              className="flex-1 h-7 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors disabled:opacity-50"
            >
              {checkState.kind === "loading" ? "查询中…" : "一致性问题"}
            </button>
          </div>

          {/* 一致性问题（inline） */}
          {checkState.kind === "done" && (
            <div className="text-[11.5px] rounded-md bg-bg p-2 space-y-1">
              {checkState.issues.length === 0 ? (
                checkState.reportAt === null ? (
                  <span className="text-text-mute">
                    这本书还没跑过全文体检，暂无一致性记录。
                    <button
                      type="button"
                      onClick={onOpenAiTools}
                      className="ml-1 text-brand hover:underline"
                    >
                      去体检 →
                    </button>
                  </span>
                ) : (
                  <span className="text-success">
                    ✓ {formatRelative(new Date(checkState.reportAt).getTime())}
                    的体检未发现该角色的未解决问题
                  </span>
                )
              ) : (
                <ul className="space-y-1">
                  {checkState.issues.slice(0, 3).map((i) => (
                    <li key={i.id} className="text-text-soft">
                      <span
                        className={`inline-block mr-1 px-1 rounded text-[10px] ${
                          i.level === "high"
                            ? "bg-danger/15 text-danger"
                            : i.level === "mid"
                              ? "bg-warn/15 text-warn"
                              : "bg-bg text-text-mute"
                        }`}
                      >
                        {i.level}
                      </span>
                      {i.title}
                    </li>
                  ))}
                  {checkState.issues.length > 3 && (
                    <li className="text-text-mute">
                      …共 {checkState.issues.length} 条，详见「构思 → 人物」
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}
          {checkState.kind === "error" && (
            <div className="text-[11.5px] text-danger flex items-center gap-2">
              <span className="flex-1">{checkState.message}</span>
              <button
                type="button"
                onClick={() => void loadIssues()}
                className="shrink-0 underline hover:no-underline"
              >
                重试
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function PeopleSkeleton() {
  return (
    <ul className="space-y-2 pt-1">
      {[0, 1, 2].map((i) => (
        <li
          key={i}
          className="h-14 rounded-lg bg-bg/60 animate-pulse border border-border-soft"
        />
      ))}
    </ul>
  );
}

function PeopleEmptyState({
  filter,
  hasAny,
  hasKeyword,
  ctxStatus,
  onRetryContext,
}: {
  filter: PeopleFilter;
  hasAny: boolean;
  hasKeyword: boolean;
  ctxStatus: ContextStatus;
  onRetryContext: () => void;
}) {
  if (!hasAny) {
    return (
      <EmptyBlock text="这本书还没有人物。" hint="前往「构思 → 人物」新建" />
    );
  }
  if (hasKeyword) {
    return <EmptyBlock text="没有匹配的人物" />;
  }
  // 「本章相关」筛不出东西时，"没数据 / 还没算出来 / 请求失败"是三件事，不能混为一谈
  if (filter === "in-chapter") {
    if (ctxStatus === "no-chapter") {
      return <EmptyBlock text="未选中章节，无法判断本章相关人物" />;
    }
    if (ctxStatus === "loading") {
      return <EmptyBlock text="正在识别本章相关人物…" />;
    }
    if (ctxStatus === "error") {
      return (
        <div className="py-12 flex flex-col items-center gap-2 text-text-mute text-[12.5px] px-4 text-center">
          <span className="text-danger">上下文加载失败，无法判断本章相关人物</span>
          <button
            type="button"
            onClick={onRetryContext}
            className="h-7 px-3 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors"
          >
            重试
          </button>
        </div>
      );
    }
    return (
      <EmptyBlock
        text="本章正文未识别到已建档的人物"
        hint="识别靠姓名与别名的字面匹配，可在角色卡补上文中用的简称"
      />
    );
  }
  return <EmptyBlock text="没有符合条件的人物" />;
}

function EmptyBlock({ text, hint }: { text: string; hint?: string }) {
  return (
    <div className="py-12 flex flex-col items-center gap-2 text-text-mute text-[12.5px] px-4 text-center">
      <span>{text}</span>
      {hint && <span className="text-[11px]">{hint}</span>}
    </div>
  );
}

// ===========================================================================
// 设定 Tab
// ===========================================================================

type SettingsSegment = "in-chapter" | "all" | "forbidden" | "history";

const settingsSegments: { key: SettingsSegment; label: string }[] = [
  { key: "in-chapter", label: "本章相关" },
  { key: "all", label: "全部" },
  { key: "forbidden", label: "禁忌" },
  // 「历史 & 时间线」条目按年代（timelineYear）排成时间轴
  { key: "history", label: "时间线" },
];

function SettingsTabContent({
  active,
  workId,
  onInsertText,
  context,
}: {
  active: boolean;
  workId?: string;
  onInsertText?: (text: string) => void;
  context: WriteContextState;
}) {
  // 只有本 Tab 用得上全量条目；Tab 是懒挂载 + 保活的，放这里等于"打开才拉、只拉一次"
  const worldEntries = useWorldEntries(workId);
  const [seg, setSeg] = useState<SettingsSegment>("in-chapter");
  const [drawerEntry, setDrawerEntry] = useState<WorldEntrySummary | null>(null);
  const closeDrawer = useCallback(() => setDrawerEntry(null), []);
  // Tab 保活：切走后本 Tab 只是 display:none，抽屉会跟着隐形，
  // 但它锁着 body 滚动 —— 必须显式关掉，否则页面会莫名不能滚
  useEffect(() => {
    if (!active) setDrawerEntry(null);
  }, [active]);

  const { ctx, status: ctxStatus } = context;
  const items = worldEntries.items;
  const inChapterIds = useMemo(
    () => (ctx ? new Set(ctx.worldRules.map((r) => r.id)) : null),
    [ctx],
  );
  const fallback = !!ctx?.worldRulesFallback;

  const list = useMemo(() => {
    if (!items) return [];
    if (seg === "in-chapter") {
      if (!inChapterIds) return [];
      return items.filter((e) => inChapterIds.has(e.id));
    }
    if (seg === "forbidden") return items.filter((e) => e.forbidden);
    if (seg === "history") return items.filter((e) => e.category === "history");
    return items;
  }, [items, seg, inChapterIds]);

  if (worldEntries.error) {
    return (
      <div className="px-4 py-6 flex flex-col items-center gap-2 text-center">
        <span className="text-[12.5px] text-danger">{worldEntries.error}</span>
        <button
          type="button"
          onClick={worldEntries.reload}
          className="h-7 px-3 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors"
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Segment 切换 */}
      <div className="px-3 pt-3">
        <div className="flex items-center gap-0.5 p-0.5 bg-bg rounded-lg">
          {settingsSegments.map((s) => {
            const active = seg === s.key;
            const label =
              s.key === "in-chapter" && fallback ? "置顶设定" : s.label;
            return (
              <button
                key={s.key}
                onClick={() => setSeg(s.key)}
                className={`flex-1 h-7 rounded-md text-[11.5px] transition-colors ${
                  active
                    ? "bg-panel text-text font-medium shadow-sm"
                    : "text-text-soft hover:text-text"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {seg === "in-chapter" && fallback && (
        <div className="px-3 pt-2 text-[11px] text-text-mute leading-relaxed">
          本章正文未匹配到关联规则，以下为作品置顶规则。
        </div>
      )}

      <ScrollArea className="flex-1 mt-2" viewportClassName="px-3 pb-3">
        {items === null ? (
          <PeopleSkeleton />
        ) : list.length === 0 ? (
          <SettingsEmptyState
            seg={seg}
            hasAny={items.length > 0}
            ctxStatus={ctxStatus}
            onRetryContext={context.reload}
          />
        ) : seg === "history" ? (
          <WorldTimeline entries={list} workId={workId} compact onView={setDrawerEntry} />
        ) : (
          <ul className="space-y-2">
            {list.map((e) => (
              <SettingEntryCard
                key={e.id}
                entry={e}
                onView={() => setDrawerEntry(e)}
                onInsertText={onInsertText}
              />
            ))}
          </ul>
        )}
      </ScrollArea>

      <div className="px-3 pb-1 pt-2 border-t border-border-soft">
        <Link
          href={workId ? `/world?work=${workId}` : "/worldview"}
          className="w-full flex items-center justify-center gap-1.5 h-8 rounded-md text-[12.5px] text-text-soft hover:bg-bg hover:text-brand transition-colors"
        >
          <IconGlobe width={12} height={12} />
          打开世界观
        </Link>
      </div>

      {drawerEntry && (
        <SettingDrawer entry={drawerEntry} onClose={closeDrawer} />
      )}
    </div>
  );
}

function SettingEntryCard({
  entry,
  onView,
  onInsertText,
}: {
  entry: WorldEntrySummary;
  onView: () => void;
  onInsertText?: (text: string) => void;
}) {
  const categoryLabel = WORLD_LABEL[entry.category] ?? entry.category;
  const [inserted, setInserted] = useState(false);
  const insertRef = () => {
    onInsertText?.(entry.title);
    setInserted(true);
    setTimeout(() => setInserted(false), 1200);
  };
  return (
    <li
      className={`border rounded-lg p-2.5 bg-panel transition-colors ${
        entry.forbidden
          ? "border-danger/40 hover:border-danger"
          : "border-border hover:border-brand"
      }`}
    >
      <div className="flex items-center gap-1.5 mb-1">
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-bg text-text-soft shrink-0">
          {categoryLabel}
        </span>
        <span className="text-[12.5px] font-medium text-text truncate flex-1">
          {entry.title}
        </span>
        {entry.forbidden && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-danger/10 text-danger shrink-0">
            禁忌
          </span>
        )}
        {entry.pinned && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-soft text-brand shrink-0">
            置顶
          </span>
        )}
      </div>
      {entry.summary && (
        <p className="text-[11.5px] text-text-soft leading-relaxed line-clamp-2">
          {entry.summary}
        </p>
      )}
      <div className="flex items-center gap-1 mt-2">
        <button
          onClick={onView}
          className="flex-1 px-1 py-1 text-[11.5px] rounded-md border border-border text-text-soft hover:text-brand hover:border-brand transition-colors"
        >
          查看
        </button>
        <button
          onClick={insertRef}
          disabled={!onInsertText}
          title={onInsertText ? "在光标处插入规则名" : "编辑器未就绪"}
          className="flex-1 px-1 py-1 text-[11.5px] rounded-md border border-border text-text-soft hover:text-brand hover:border-brand transition-colors disabled:opacity-50"
        >
          {inserted ? "✓ 已插入" : "插入引用"}
        </button>
      </div>
    </li>
  );
}

function SettingsEmptyState({
  seg,
  hasAny,
  ctxStatus,
  onRetryContext,
}: {
  seg: SettingsSegment;
  hasAny: boolean;
  ctxStatus: ContextStatus;
  onRetryContext: () => void;
}) {
  if (!hasAny) {
    return (
      <EmptyBlock
        text="这本书还没有世界观条目。"
        hint="前往「构思 → 世界观」新建"
      />
    );
  }
  if (seg === "in-chapter") {
    if (ctxStatus === "no-chapter") {
      return <EmptyBlock text="未选中章节，无法判断本章相关设定" />;
    }
    if (ctxStatus === "loading") {
      return <EmptyBlock text="正在匹配本章相关设定…" />;
    }
    if (ctxStatus === "error") {
      return (
        <div className="py-12 flex flex-col items-center gap-2 text-text-mute text-[12.5px] px-4 text-center">
          <span className="text-danger">上下文加载失败，无法判断本章相关设定</span>
          <button
            type="button"
            onClick={onRetryContext}
            className="h-7 px-3 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors"
          >
            重试
          </button>
        </div>
      );
    }
    return (
      <EmptyBlock
        text="本章正文未匹配到世界观条目"
        hint="匹配靠条目标题的字面出现，正文里写到时会自动关联"
      />
    );
  }
  if (seg === "forbidden") {
    return <EmptyBlock text="暂无禁忌条目（在「构思 → 世界观」可标记）" />;
  }
  if (seg === "history") {
    return <EmptyBlock text="暂无「历史 & 时间线」条目" hint="在世界观页新建时选这个分类并填写年代" />;
  }
  return <EmptyBlock text="暂无设定" />;
}

function SettingDrawer({
  entry,
  onClose,
}: {
  entry: WorldEntrySummary;
  onClose: () => void;
}) {
  const categoryLabel = WORLD_LABEL[entry.category] ?? entry.category;
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    // 覆盖层是 fixed，不锁 body 的话滚轮会穿透到底下的右栏
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const prevFocus = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={entry.title}
        tabIndex={-1}
        className="absolute right-0 top-0 bottom-0 w-[480px] max-w-[90vw] bg-panel shadow-xl flex flex-col outline-none"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-bg text-text-soft shrink-0">
              {categoryLabel}
            </span>
            <h2 className="text-[15px] font-semibold truncate">{entry.title}</h2>
            {entry.forbidden && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-danger/10 text-danger shrink-0">
                禁忌
              </span>
            )}
            {entry.pinned && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-soft text-brand shrink-0">
                置顶
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 grid place-items-center rounded text-text-mute hover:bg-bg hover:text-text text-lg leading-none"
            aria-label="关闭"
          >
            ×
          </button>
        </div>
        <ScrollArea className="flex-1" viewportClassName="px-5 py-4 space-y-4">
          {entry.summary && (
            <div>
              <div className="text-[11px] text-text-mute mb-1">摘要</div>
              <p className="text-[13px] text-text-soft leading-relaxed">
                {entry.summary}
              </p>
            </div>
          )}
          {entry.desc && (
            <div>
              <div className="text-[11px] text-text-mute mb-1">详情</div>
              <p className="text-[13px] text-text leading-relaxed whitespace-pre-wrap">
                {entry.desc}
              </p>
            </div>
          )}
          {entry.rules.length > 0 && (
            <div>
              <div className="text-[11px] text-text-mute mb-1.5">规则细则</div>
              <ul className="space-y-1.5 text-[12.5px] text-text-soft">
                {entry.rules.map((r, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="w-1 h-1 mt-1.5 rounded-full bg-text-mute shrink-0" />
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </ScrollArea>
      </aside>
    </div>
  );
}

// ===========================================================================
// AI 工具 Tab
// ===========================================================================

/** 后端 chapter_check 用这个哨兵 taskId 表示「内容没变，直接用旧结果」 */
const CACHED_TASK_ID = "(cached)";
/** issues.service 对全书列表的硬上限，命中即说明被截断（按 scopeId 精查的地方不受影响） */
const ISSUE_QUERY_CAP = 200;
/** 正文短到这个程度时 LLM 只能硬编伏笔（后端 extract_hooks 目前没有守卫，前端先挡一道） */
const MIN_WORDS_FOR_HOOKS = 100;
/** 与后端 generateSummary 的 30 字守卫对齐，避免明知会 400 还发请求 */
const MIN_WORDS_FOR_SUMMARY = 30;

interface Feedback {
  tone: "info" | "warn" | "error";
  text: string;
}

const FEEDBACK_CLASS: Record<Feedback["tone"], string> = {
  info: "bg-brand-soft/40 text-brand",
  warn: "bg-warn/10 text-warn",
  error: "bg-danger/10 text-danger",
};

/**
 * 任务在 worker 里失败时，错误码和文案只存在于任务详情里。
 * 包成 ApiError 才能复用统一的中文错误映射。
 */
async function describeTaskFailure(
  taskId: string,
  fallback: string,
): Promise<string> {
  try {
    const d = await apiAiHistory.detail(taskId);
    if (d.errorCode || d.errorMessage) {
      return formatApiError(
        new ApiError({
          code: (d.errorCode ?? "INTERNAL_ERROR") as ErrorCode,
          message: d.errorMessage ?? "",
          status: 500,
        }),
        { fallback },
      );
    }
  } catch {
    // 详情也拉不到时用兜底文案，不能让"查询失败"把"任务失败"盖掉
  }
  return fallback;
}

function AIToolsTabContent({
  active,
  activeChapterId,
  workId,
  chapters,
  context,
  currentGoal,
  onApplyGoal,
}: {
  active: boolean;
  activeChapterId?: string;
  workId?: string;
  chapters?: ChapterSummary[];
  context: WriteContextState;
  currentGoal?: string | null;
  onApplyGoal?: (goal: string) => Promise<void>;
}) {
  const [issues, setIssues] = useState<ConsistencyIssueDTO[]>([]);
  const [report, setReport] = useState<AnalysisReportDTO | null>(null);
  const [loading, setLoading] = useState(false);
  /** 列表/报告拉取失败：必须和"确实没有问题"区分，否则是在给假保证 */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<
    "chapter" | "full" | "summary" | "hooks" | null
  >(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [checkedChapterId, setCheckedChapterId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [chapterFilter, setChapterFilter] = useState(true); // 默认只看本章相关

  // 未选中章节时「本章」范围没有意义：参数会被省略、后端返回的是全书 issues
  const scopedToChapter = chapterFilter && !!activeChapterId;
  const chapterWordCount = context.ctx?.chapter.wordCount ?? null;

  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const say = useCallback(
    (tone: Feedback["tone"], text: string, autoHideMs?: number) => {
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
      setFeedback({ tone, text });
      if (autoHideMs) {
        feedbackTimer.current = setTimeout(() => setFeedback(null), autoHideMs);
      }
    },
    [],
  );
  useEffect(
    () => () => {
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    },
    [],
  );

  const reqSeq = useRef(0);
  const reload = useCallback(async () => {
    if (!workId) return;
    // 快速切「本章 ↔ 全部」时慢响应会盖掉快响应，只认最后一次请求
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const [iss, rpt] = await Promise.all([
        apiIssues.listByWork(workId, {
          resolved: false,
          chapterId: scopedToChapter ? activeChapterId : undefined,
        }),
        apiReports.latest(workId),
      ]);
      if (seq !== reqSeq.current) return;
      setIssues(iss);
      setReport(rpt);
      setLoadError(null);
      setLoaded(true);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setLoadError(formatApiError(e, { fallback: "加载体检数据失败" }));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [workId, activeChapterId, scopedToChapter]);

  // Tab 保活后即使隐藏也会跟着 activeChapterId 变化重跑，隐藏时不必打接口，
  // 重新切回来时 active 翻转会补一次
  useEffect(() => {
    if (!active) return;
    void reload();
  }, [reload, active]);

  /**
   * waitForTask 的四种终态各有各的说法。只有 succeeded 才允许说"完成"——
   * 把 failed / timeout 也说成完成，等于系统性地吞掉 AI 任务的失败。
   */
  const settleTask = async (
    result: WaitTaskResult,
    taskId: string,
    opts: { done: string; failed: string },
  ): Promise<boolean> => {
    if (result === "succeeded") {
      say("info", opts.done, 4000);
      return true;
    }
    if (result === "failed") {
      say("error", await describeTaskFailure(taskId, opts.failed));
    } else if (result === "cancelled") {
      say("warn", "任务已取消");
    } else {
      say("warn", "任务仍在后台运行，稍后回到本页即可看到结果");
    }
    return false;
  };

  const cancelRunning = async () => {
    if (!busyTaskId || cancelling) return;
    setCancelling(true);
    try {
      await apiAiTasks.cancel(busyTaskId);
      say("warn", "已请求取消，等待任务停止…");
    } catch (e) {
      say("error", formatApiError(e, { fallback: "取消失败" }));
    } finally {
      setCancelling(false);
    }
  };

  const runChapterCheck = async () => {
    if (!activeChapterId) return;
    setBusy("chapter");
    setBusyTaskId(null);
    say("info", "正在体检本章…");
    try {
      const r = await apiAnalyze.runChapterCheck(activeChapterId);
      // skipped 有两种含义：哨兵 taskId 表示"内容没变可以用旧结果"，
      // 否则是"已有同类任务在跑"，必须继续等它，不能当成已完成。
      if (r.skipped && r.taskId === CACHED_TASK_ID) {
        say(
          "info",
          r.cachedAt
            ? `本章内容未变，沿用 ${formatRelative(new Date(r.cachedAt).getTime())}的结果`
            : "本章内容未变，沿用上次结果",
          4000,
        );
      } else {
        if (r.skipped) say("info", "本章已有体检在跑，正在等它完成…");
        setBusyTaskId(r.taskId);
        const result = await waitForTask(r.taskId, 60);
        await settleTask(result, r.taskId, {
          done: "本章体检完成",
          failed: "本章体检失败",
        });
        if (result === "succeeded") {
          setCheckedChapterId(activeChapterId);
        }
      }
      await reload();
    } catch (e) {
      say("error", formatApiError(e, { fallback: "体检失败" }));
    } finally {
      setBusy(null);
      setBusyTaskId(null);
    }
  };

  const runAnalyzeFull = async () => {
    if (!workId) return;
    setBusy("full");
    setBusyTaskId(null);
    say("info", "正在体检全文（可能 30-60s）…");
    try {
      const r = await apiAnalyze.runAnalyzeFull(workId);
      if (r.skipped && r.cachedReportId) {
        say("info", "最近 5 分钟内已体检过，展示上一次结果", 4000);
      } else {
        if (r.skipped) say("info", "全文体检正在进行中，正在等它完成…");
        setBusyTaskId(r.parentTaskId);
        const result = await waitForTask(r.parentTaskId, 180);
        await settleTask(result, r.parentTaskId, {
          done: "全文体检完成",
          failed: "全文体检失败",
        });
      }
      await reload();
    } catch (e) {
      say("error", formatApiError(e, { fallback: "体检失败" }));
    } finally {
      setBusy(null);
      setBusyTaskId(null);
    }
  };

  const [resolvingIssue, setResolvingIssue] = useState<string | null>(null);
  const resolve = async (id: string) => {
    if (resolvingIssue) return;
    setResolvingIssue(id);
    try {
      await apiIssues.update(id, { resolved: true });
      setIssues((cur) => cur.filter((i) => i.id !== id));
    } catch (e) {
      say("error", formatApiError(e, { fallback: "标记失败" }));
    } finally {
      setResolvingIssue(null);
    }
  };

  // A.1.3「生成本章梗概」：跑 chapter_summary → 展示结果 → 可二次确认应用到 goal
  const [summaryResult, setSummaryResult] = useState<{
    text: string;
    applied: boolean;
    applying: boolean;
  } | null>(null);

  const runSummarize = async () => {
    if (!activeChapterId) return;
    setBusy("summary");
    setBusyTaskId(null);
    say("info", "正在生成本章梗概…");
    setSummaryResult(null);
    try {
      const r = await apiChapters.summarize(activeChapterId);
      // 这里的 skipped 只有一种含义：同章已有 chapter_summary 在跑，taskId 是那一个
      if (r.skipped) say("info", "本章梗概任务已在运行，正在等它完成…");
      setBusyTaskId(r.taskId);
      const result = await waitForTask(r.taskId, 60);
      const ok = await settleTask(result, r.taskId, {
        done: "梗概已生成",
        failed: "梗概生成失败",
      });
      // 任务没成功就绝对不能去读 detail.summary：那读到的是"上一次"的旧摘要，
      // 会被当成本次结果展示，甚至一键写进本章目标。
      if (!ok) return;
      const detail = await apiChapters.detail(activeChapterId);
      if (detail.summary) {
        setSummaryResult({
          text: detail.summary,
          applied: false,
          applying: false,
        });
      } else {
        say("warn", "任务已完成但没读到梗概，请稍后重试");
      }
    } catch (e) {
      say("error", formatApiError(e, { fallback: "生成失败" }));
    } finally {
      setBusy(null);
      setBusyTaskId(null);
    }
  };

  const [confirmOverwriteGoal, setConfirmOverwriteGoal] = useState(false);

  const commitSummaryToGoal = async () => {
    if (!activeChapterId || !summaryResult || !onApplyGoal) return;
    setConfirmOverwriteGoal(false);
    setSummaryResult({ ...summaryResult, applying: true });
    try {
      await onApplyGoal(summaryResult.text);
      setSummaryResult({ ...summaryResult, applied: true, applying: false });
    } catch (e) {
      setSummaryResult({ ...summaryResult, applying: false });
      say("error", formatApiError(e, { fallback: "应用失败" }));
    }
  };

  const applySummaryToGoal = async () => {
    if (!activeChapterId || !summaryResult || !onApplyGoal) return;
    const existing = currentGoal?.trim();
    if (existing) {
      setConfirmOverwriteGoal(true);
      return;
    }
    await commitSummaryToGoal();
  };

  // A.1.3「提取本章伏笔」：候选勾选后批量入伏笔库（plantedAt = 当前章）
  const [hookCandidates, setHookCandidates] = useState<Array<{
    title: string;
    description: string;
    importance: number;
    checked: boolean;
    saved: boolean;
  }> | null>(null);
  const [savingHooks, setSavingHooks] = useState(false);

  const runExtractHooks = async () => {
    if (!activeChapterId) return;
    setBusy("hooks");
    setBusyTaskId(null);
    say("info", "正在扫描本章伏笔…");
    setHookCandidates(null);
    try {
      const r = await apiChapters.extractHooks(activeChapterId);
      if (r.skipped) say("info", "本章伏笔扫描已在运行，正在等它完成…");
      setBusyTaskId(r.taskId);
      const result = await waitForTask(r.taskId, 60);
      const ok = await settleTask(result, r.taskId, {
        done: "扫描完成",
        failed: "伏笔扫描失败",
      });
      // 失败 / 超时时 output 是 null，hooks 会是空数组——绝不能把它说成"这章没有伏笔"
      if (!ok) return;
      const detail = await apiAiHistory.detail(r.taskId);
      const hooks =
        ((detail.output as {
          hooks?: Array<{
            title: string;
            description: string;
            importance: number;
          }>;
        } | null)?.hooks) ?? [];
      if (hooks.length === 0) {
        say("warn", "本章未识别到伏笔候选");
      } else {
        setHookCandidates(
          hooks.map((h) => ({ ...h, checked: true, saved: false })),
        );
        say("info", `识别到 ${hooks.length} 条候选`, 4000);
      }
    } catch (e) {
      say("error", formatApiError(e, { fallback: "提取失败" }));
    } finally {
      setBusy(null);
      setBusyTaskId(null);
    }
  };

  const saveHooks = async () => {
    if (!workId || !activeChapterId || !hookCandidates || savingHooks) return;
    const targets = hookCandidates
      .map((h, index) => ({ h, index }))
      .filter(({ h }) => h.checked && !h.saved);
    if (targets.length === 0) return;
    setSavingHooks(true);
    let ok = 0;
    let firstError: string | null = null;
    for (const { h, index } of targets) {
      try {
        await apiForeshadows.create(workId, {
          title: h.title,
          description: h.description,
          importance: h.importance,
          plantedAt: activeChapterId,
          status: "active",
        });
        ok += 1;
        // 逐条落库就逐条打标：中途失败后重试时不会把已入库的再建一遍
        setHookCandidates((cur) =>
          cur ? cur.map((x, j) => (j === index ? { ...x, saved: true } : x)) : cur,
        );
      } catch (e) {
        if (!firstError) firstError = formatApiError(e, { fallback: "入库失败" });
      }
    }
    setSavingHooks(false);
    const failed = targets.length - ok;
    if (failed === 0) {
      say("info", `已入库 ${ok} 条`, 4000);
    } else {
      say(
        "error",
        `已入库 ${ok} 条，${failed} 条失败：${firstError ?? "未知原因"}。失败项仍可重新入库。`,
      );
    }
  };

  const groups = useMemo(() => {
    const high = issues.filter((i) => i.level === "high");
    const mid = issues.filter((i) => i.level === "mid");
    const low = issues.filter((i) => i.level === "low");
    return { high, mid, low };
  }, [issues]);

  // 报告快照里的全书未解决问题总数（用于"本章"模式下提示"全书还有 N 条"）
  const reportTotalIssues = useMemo(() => {
    if (!report) return null;
    const s = report.payload.issuesSummary;
    return s.high + s.mid + s.low;
  }, [report]);

  const chapterMap = useMemo(() => {
    const m = new Map<string, ChapterSummary>();
    for (const c of chapters ?? []) m.set(c.id, c);
    return m;
  }, [chapters]);

  const tooShortForSummary =
    chapterWordCount !== null && chapterWordCount < MIN_WORDS_FOR_SUMMARY;
  const tooShortForHooks =
    chapterWordCount !== null && chapterWordCount < MIN_WORDS_FOR_HOOKS;

  return (
    <ScrollArea className="flex-1" viewportClassName="p-3">
      <div className="space-y-3">
        {/* 体检入口 */}
        {/*
          这里刻意不放「本章 / 全部」切换：它只过滤下方的问题列表，
          放在体检按钮上方会被读成「本章体检 / 全文体检」的作用域开关。
          作用域已经写在每个按钮的标题里，切换器挪到「待解决问题」卡头。
        */}
        <Section
          icon={<IconTarget width={14} height={14} className="text-brand" />}
          title="体检"
        >
          <div className="space-y-1.5">
            <AIToolButton
              title={busy === "chapter" ? "体检中…（约 10 秒）" : "本章体检"}
              desc="冲突 / 节奏 / 爽点 / 目标 / 对话"
              active={busy === "chapter"}
              disabled={!activeChapterId || busy !== null}
              hint={!activeChapterId ? "先选中一个章节" : undefined}
              onClick={runChapterCheck}
            />
            <AIToolButton
              title={busy === "full" ? "全文体检中…（约 30-60 秒）" : "全文体检"}
              desc="人物 / 规则 / 伏笔 / 节奏 / 内核"
              active={busy === "full"}
              disabled={!workId || busy !== null}
              onClick={runAnalyzeFull}
            />
            <AIToolButton
              title={busy === "summary" ? "生成中…" : "生成本章梗概"}
              desc="60-100 字摘要，可一键设为本章目标"
              active={busy === "summary"}
              disabled={!activeChapterId || tooShortForSummary || busy !== null}
              hint={
                !activeChapterId
                  ? "先选中一个章节"
                  : tooShortForSummary
                    ? `正文不足 ${MIN_WORDS_FOR_SUMMARY} 字，无需生成摘要`
                    : undefined
              }
              onClick={runSummarize}
            />
            {summaryResult && (
              <div className="text-[11.5px] rounded-md bg-bg p-2 space-y-1.5">
                <div className="text-text-soft leading-relaxed">
                  {summaryResult.text}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => void applySummaryToGoal()}
                    disabled={
                      summaryResult.applied ||
                      summaryResult.applying ||
                      !onApplyGoal
                    }
                    title={onApplyGoal ? undefined : "写作页外不可用"}
                    className="px-2 h-6 rounded bg-brand text-white text-[11px] hover:bg-brand-strong disabled:opacity-60"
                  >
                    {summaryResult.applied
                      ? "✓ 已设为本章目标"
                      : summaryResult.applying
                        ? "应用中…"
                        : "设为本章目标"}
                  </button>
                  <button
                    onClick={() => setSummaryResult(null)}
                    className="px-2 h-6 rounded text-[11px] text-text-mute hover:bg-panel whitespace-nowrap shrink-0"
                  >
                    关闭
                  </button>
                </div>
              </div>
            )}
            {confirmOverwriteGoal && (
              <ConfirmDialog
                title="覆盖本章目标？"
                description={`本章已有目标，将被替换：\n\n${currentGoal?.trim() ?? ""}`}
                confirmText="确定覆盖"
                cancelText="取消"
                onConfirm={() => void commitSummaryToGoal()}
                onCancel={() => setConfirmOverwriteGoal(false)}
              />
            )}
            <AIToolButton
              title={busy === "hooks" ? "扫描中…（约 10 秒）" : "提取本章伏笔"}
              desc="扫描候选 → 勾选入伏笔库"
              active={busy === "hooks"}
              disabled={!activeChapterId || tooShortForHooks || busy !== null}
              hint={
                !activeChapterId
                  ? "先选中一个章节"
                  : tooShortForHooks
                    ? `正文不足 ${MIN_WORDS_FOR_HOOKS} 字，无法提取伏笔`
                    : undefined
              }
              onClick={runExtractHooks}
            />
            {hookCandidates && (
              <div className="text-[11.5px] rounded-md bg-bg p-2 space-y-1.5">
                <ul className="space-y-1">
                  {hookCandidates.map((h, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <Checkbox
                        checked={h.checked}
                        disabled={h.saved}
                        size="sm"
                        onChange={(checked) =>
                          setHookCandidates((cur) =>
                            cur
                              ? cur.map((x, j) =>
                                  j === i
                                    ? { ...x, checked }
                                    : x,
                                )
                              : cur,
                          )
                        }
                        className="mt-0.5"
                      />
                      <span className="flex-1 leading-snug">
                        <span className="font-medium text-text">
                          {h.title}
                        </span>
                        <span className="ml-1 text-[10px] text-warn">
                          {"★".repeat(h.importance)}
                        </span>
                        {h.saved && (
                          <span className="ml-1 text-[10px] text-success">
                            已入库
                          </span>
                        )}
                        <span className="block text-text-mute">
                          {h.description}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    onClick={() => void saveHooks()}
                    disabled={
                      savingHooks ||
                      !hookCandidates.some((h) => h.checked && !h.saved)
                    }
                    className="px-2 h-6 rounded bg-brand text-white text-[11px] hover:bg-brand-strong disabled:opacity-60"
                  >
                    {savingHooks ? "入库中…" : "勾选项加入伏笔库"}
                  </button>
                  <button
                    onClick={() => setHookCandidates(null)}
                    className="px-2 h-6 rounded text-[11px] text-text-mute hover:bg-panel"
                  >
                    关闭
                  </button>
                </div>
              </div>
            )}
            {feedback && (
              <div
                className={`flex items-start gap-2 text-[11.5px] px-2 py-1 rounded ${FEEDBACK_CLASS[feedback.tone]}`}
              >
                <span className="flex-1 leading-relaxed">{feedback.text}</span>
                {busy !== null && busyTaskId && (
                  <button
                    type="button"
                    onClick={() => void cancelRunning()}
                    disabled={cancelling}
                    className="shrink-0 underline hover:no-underline disabled:opacity-50"
                  >
                    {cancelling ? "取消中…" : "取消"}
                  </button>
                )}
                {busy === null && feedback.tone !== "info" && (
                  <button
                    type="button"
                    onClick={() => setFeedback(null)}
                    aria-label="关闭提示"
                    className="shrink-0 opacity-60 hover:opacity-100 leading-none"
                  >
                    ×
                  </button>
                )}
              </div>
            )}
          </div>
        </Section>

        {/* 报告卡 */}
        {report && (
          <Section
            icon={<IconChart width={14} height={14} className="text-text-soft" />}
            title="最新体检报告"
            action={
              <span className="text-[11px] text-text-mute">
                {formatRelative(new Date(report.generatedAt).getTime())}
              </span>
            }
          >
            <div className="text-[12.5px] text-text mb-2">
              综合分{" "}
              <span className="font-semibold text-brand text-[15px]">
                {report.payload.overallScore}
              </span>
              <span className="text-text-mute text-[11.5px] ml-2">
                / 100 · {report.basisChapters} 章 ·{" "}
                {report.basisWords.toLocaleString()} 字
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {report.payload.metrics.map((m) => (
                <div
                  key={m.name}
                  className="border border-border rounded-md p-1.5"
                >
                  <div className="text-[10.5px] text-text-mute">{m.name}</div>
                  {/*
                    current 可能是 null（章数不够 / 没跑过章节体检）。
                    /analyze 一直有 null 分支，这里之前没有，会渲染成空值加一个凭空的箭头。
                  */}
                  {m.current == null ? (
                    <div className="text-[11px] text-text-mute">
                      {m.unmeasuredReason ?? "本次未检测"}
                    </div>
                  ) : (
                    <div className="text-[12.5px] font-medium text-text">
                      {m.current}
                      <span className="text-[10.5px] text-text-mute ml-1">
                        / {m.baseline}
                      </span>
                      {/* 无方向的指标（如对话占比）不画好坏箭头 */}
                      {m.higherIsBetter !== null && (
                        <span
                          className={`ml-1 text-[10px] ${
                            m.betterThanBaseline ? "text-success" : "text-warn"
                          }`}
                        >
                          {m.betterThanBaseline ? "↑" : "↓"}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="mt-2 text-[11.5px] text-text-soft flex gap-3">
              <span>
                高 <span className="text-danger font-medium">{report.payload.issuesSummary.high}</span>
              </span>
              <span>
                中 <span className="text-warn font-medium">{report.payload.issuesSummary.mid}</span>
              </span>
              <span>
                低 <span className="text-text-mute font-medium">{report.payload.issuesSummary.low}</span>
              </span>
            </div>
          </Section>
        )}

        {/* Issues */}
        <Section
          icon={<IconLightning width={14} height={14} className="text-warn" />}
          title="待解决问题"
          action={
            <div className="flex items-center gap-2">
              <div
                className="inline-flex items-center rounded-md border border-border bg-bg p-0.5 text-[11px]"
                role="tablist"
                aria-label="问题范围"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={scopedToChapter}
                  onClick={() => setChapterFilter(true)}
                  disabled={!activeChapterId}
                  className={`px-2 py-0.5 rounded-[5px] transition-colors disabled:opacity-50 ${
                    scopedToChapter
                      ? "bg-panel text-text shadow-sm"
                      : "text-text-mute hover:text-text"
                  }`}
                  title={
                    activeChapterId ? "只看与当前章相关的问题" : "未选择章节"
                  }
                >
                  本章
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={!scopedToChapter}
                  onClick={() => setChapterFilter(false)}
                  className={`px-2 py-0.5 rounded-[5px] transition-colors ${
                    !scopedToChapter
                      ? "bg-panel text-text shadow-sm"
                      : "text-text-mute hover:text-text"
                  }`}
                  title="查看全书的所有未解决问题"
                >
                  全部
                </button>
              </div>
              <span className="text-[11px] text-text-mute">
                {loading ? "加载中…" : loadError ? "—" : `${issues.length} 条`}
              </span>
            </div>
          }
        >
          <div className="-mt-1 mb-2 text-[11px] text-text-mute leading-relaxed">
            {scopedToChapter ? (
              <>
                仅显示「本章」相关
                {!loading && !loadError && reportTotalIssues !== null && (
                  <>
                    （全书共 {reportTotalIssues} 条,
                    <button
                      type="button"
                      onClick={() => setChapterFilter(false)}
                      className="text-brand hover:underline"
                    >
                      查看全部
                    </button>
                    ）
                  </>
                )}
              </>
            ) : chapterFilter ? (
              <>未选中章节，显示全书所有未解决问题</>
            ) : (
              <>显示全书所有未解决问题</>
            )}
          </div>
          {loadError ? (
            <div className="py-3 flex flex-col items-center gap-2 text-center">
              <span className="text-[12px] text-danger">{loadError}</span>
              <button
                type="button"
                onClick={() => void reload()}
                className="h-7 px-3 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand transition-colors"
              >
                重试
              </button>
            </div>
          ) : issues.length === 0 ? (
            <div className="text-[12px] text-text-mute text-center py-4 px-2 leading-relaxed">
              {!workId
                ? "尚未关联作品"
                : loading || !loaded
                  ? "加载中…"
                  : report
                    ? "未发现未解决的问题"
                    : checkedChapterId && checkedChapterId === activeChapterId
                      ? "本章体检通过，未发现明显问题"
                      : "暂无问题记录——跑一次上面的「全文体检」才有全书结论"}
            </div>
          ) : (
            <div className="space-y-2">
              {issues.length >= ISSUE_QUERY_CAP && (
                <div className="text-[10.5px] text-warn">
                  已达单次查询上限（{ISSUE_QUERY_CAP} 条），列表可能不完整
                </div>
              )}
              <IssueGroup
                level="high"
                items={groups.high}
                workId={workId}
                chapterMap={chapterMap}
                resolvingId={resolvingIssue}
                onResolve={resolve}
              />
              <IssueGroup
                level="mid"
                items={groups.mid}
                workId={workId}
                chapterMap={chapterMap}
                resolvingId={resolvingIssue}
                onResolve={resolve}
              />
              <IssueGroup
                level="low"
                items={groups.low}
                workId={workId}
                chapterMap={chapterMap}
                resolvingId={resolvingIssue}
                onResolve={resolve}
              />
            </div>
          )}
        </Section>

        {/* A.1.3 历史记录：本 Tab 只留入口，完整列表在 L1 AI 写作记录页 */}
        <Link
          href={workId ? `/ai-history?workId=${workId}` : "/ai-history"}
          className="block text-center text-[11.5px] text-text-mute hover:text-brand py-1 transition-colors"
        >
          查看全部 AI 任务历史 →
        </Link>
      </div>
    </ScrollArea>
  );
}

const ISSUE_LEVEL_META: Record<
  IssueLevel,
  { label: string; color: string; bg: string }
> = {
  high: { label: "高", color: "text-danger", bg: "bg-danger" },
  mid: { label: "中", color: "text-warn", bg: "bg-warn" },
  low: { label: "低", color: "text-text-soft", bg: "bg-text-soft/60" },
};

function IssueGroup({
  level,
  items,
  workId,
  chapterMap,
  resolvingId,
  onResolve,
}: {
  level: IssueLevel;
  items: ConsistencyIssueDTO[];
  workId?: string;
  chapterMap: Map<string, ChapterSummary>;
  resolvingId: string | null;
  onResolve: (id: string) => void;
}) {
  const [open, setOpen] = useState(level === "high");
  if (items.length === 0) return null;
  const meta = ISSUE_LEVEL_META[level];
  return (
    <div>
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-1.5 text-[11.5px] py-1"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${meta.bg}`} />
        <span className={`font-medium ${meta.color}`}>{meta.label}</span>
        <span className="text-text-mute">{items.length} 条</span>
        <span className="ml-auto text-text-mute">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <ul className="space-y-1.5 pl-3">
          {items.map((i) => (
            <IssueRow
              key={i.id}
              issue={i}
              workId={workId}
              chapterMap={chapterMap}
              resolving={resolvingId === i.id}
              onResolve={() => onResolve(i.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function IssueRow({
  issue,
  workId,
  chapterMap,
  resolving,
  onResolve,
}: {
  issue: ConsistencyIssueDTO;
  workId?: string;
  chapterMap: Map<string, ChapterSummary>;
  resolving: boolean;
  onResolve: () => void;
}) {
  const [expand, setExpand] = useState(false);
  const knownRefs = issue.chapterRefs.filter((r) => chapterMap.has(r));
  const unknownCount = issue.chapterRefs.length - knownRefs.length;
  return (
    <li className="text-[11.5px] border border-border rounded-md p-2 bg-panel">
      <div className="flex items-start gap-1.5">
        <button
          onClick={() => setExpand((v) => !v)}
          className="flex-1 text-left text-text font-medium"
        >
          {issue.title}
        </button>
        <button
          onClick={onResolve}
          disabled={resolving}
          className="text-[10.5px] text-text-mute hover:text-success shrink-0 mt-0.5 disabled:opacity-50"
          title="标记为已处理"
        >
          {resolving ? "…" : "✓"}
        </button>
      </div>
      <div className="text-[10.5px] text-text-mute mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-1">
        <span>
          {scopeLabel(issue.scope)} · {categoryLabel(issue.category)}
        </span>
        {knownRefs.map((ref) => {
          const c = chapterMap.get(ref)!;
          return workId ? (
            <Link
              key={ref}
              href={`/write?work=${workId}&chapter=${ref}`}
              title={c.title}
              className="px-1 rounded bg-bg hover:bg-brand-soft hover:text-brand transition-colors"
            >
              第{c.number}章
            </Link>
          ) : (
            <span key={ref} className="px-1 rounded bg-bg">
              第{c.number}章
            </span>
          );
        })}
        {unknownCount > 0 && <span>另涉及 {unknownCount} 章</span>}
      </div>
      {expand && issue.detail && (
        <div className="text-[11px] text-text-soft mt-1.5 leading-relaxed whitespace-pre-wrap">
          {issue.detail}
          {issue.fix && (
            <div className="mt-1.5 p-1.5 rounded bg-brand-soft/30 text-text">
              <span className="text-brand font-medium">建议：</span>
              {issue.fix}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function scopeLabel(scope: string): string {
  return (
    {
      chapter: "本章",
      character: "角色",
      world_entry: "规则",
      foreshadow: "伏笔",
      core: "内核",
      pacing: "节奏",
      timeline: "时间线",
    } as Record<string, string>
  )[scope] ?? scope;
}

function categoryLabel(c: string): string {
  return (
    {
      ooc: "OOC",
      rule_break: "破坏规则",
      foreshadow_lost: "伏笔遗失",
      pacing_low: "节奏低谷",
      dialog_overflow: "对话过多",
      core_drift: "内核漂移",
      excitement_lack: "缺爽点",
      goal_unclear: "目标不清",
      timeline_break: "时间线断裂",
      pov_break: "视角越界",
    } as Record<string, string>
  )[c] ?? c;
}

// ===========================================================================
// 公共小组件
// ===========================================================================

function formatRelative(ts: number): string {
  if (!Number.isFinite(ts)) return "时间未知";
  const diff = Date.now() - ts;
  // 客户端时钟慢于服务端时会算出负数，别渲染成"-3 分钟前"
  if (diff < 60000) return "刚刚";
  const min = Math.round(diff / 60000);
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

function SearchIcon() {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-text-mute shrink-0"
    >
      <circle cx={11} cy={11} r={7} />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function Section({
  icon,
  title,
  action,
  badge,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  action?: React.ReactNode;
  /** 中性计数徽标——高危配色留给真正的告警，别让"世界规则 5"看起来像红色报错 */
  badge?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border border-border rounded-lg p-3 bg-panel">
      <div className="flex items-center gap-1.5 mb-2.5">
        <span className="grid place-items-center">{icon}</span>
        <span className="text-[12.5px] font-medium text-text">{title}</span>
        {badge && (
          <span className="px-1.5 h-4 rounded text-[10px] bg-bg text-text-soft border border-border-soft grid place-items-center">
            {badge}
          </span>
        )}
        <span className="ml-auto">{action}</span>
      </div>
      {children}
    </div>
  );
}

function KV({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="text-text-soft leading-relaxed">
      <span className="text-text-mute mr-1.5">{label}</span>
      {value}
    </div>
  );
}
