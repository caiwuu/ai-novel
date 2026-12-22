"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  IconTarget,
  IconLightning,
  IconBookmark,
  IconGlobe,
  IconOutline,
  IconCheckCircle,
  IconAlertTriangle,
} from "@/components/icons";
import { SubNavHint } from "@/components/SubNav";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  api,
  apiChapters,
  apiCharacters,
  apiWorks,
  apiWorldEntries,
  type CharacterSummary,
  type WorkDetail,
  type WorldEntrySummary,
} from "@/lib/api";
import { WORLD_CATEGORY_META, formatWords } from "@/lib/format";
import { formatApiError } from "@/lib/format-error";
import { useUnsavedGuard } from "@/lib/hooks/useUnsavedGuard";
import { RelationGraph } from "@/components/RelationGraph";

const CORE_FIELDS = [
  {
    key: "coreDesire",
    label: "主角欲望",
    placeholder: "主角想要什么？例：找回身世、复仇、证明自己…",
  },
  {
    key: "coreObstacle",
    label: "外部阻碍",
    placeholder: "来自外部的压力源（敌人 / 体制 / 环境）",
  },
  {
    key: "coreFlaw",
    label: "内心缺陷",
    placeholder: "主角自身的弱点：自卑、易怒、过度信任…",
  },
  {
    key: "coreConflict",
    label: "核心冲突",
    placeholder: "欲望与缺陷的撕扯，是这本书最深的弦",
    accent: true,
  },
  {
    key: "coreCost",
    label: "失败代价",
    placeholder: "如果失败，主角会失去什么？",
  },
] as const;

type CoreFieldKey = (typeof CORE_FIELDS)[number]["key"];

type CoreDraft = Record<CoreFieldKey, string>;

/** 后端五字段声明为 `string | null`，null 的语义是清空 */
type CoreDiff = Partial<Record<CoreFieldKey, string | null>>;

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

export default function ComposePage() {
  return (
    <Suspense fallback={<LoadingShell hint="正在加载故事内核…" />}>
      <ComposeInner />
    </Suspense>
  );
}

function ComposeInner() {
  const searchParams = useSearchParams();
  const workId = searchParams.get("work");
  const [work, setWork] = useState<WorkDetail | null>(null);
  const [draft, setDraft] = useState<CoreDraft>({
    coreDesire: "",
    coreObstacle: "",
    coreFlaw: "",
    coreConflict: "",
    coreCost: "",
  });
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // 边栏数据。三块各自持有错误态：一个请求失败不能让另外两块变成"你什么都没有"
  const [chapters, setChapters] = useState<{ done: number; total: number; volumes: number } | null>(null);
  const [chaptersError, setChaptersError] = useState<string | null>(null);
  const [worldRules, setWorldRules] = useState<WorldEntrySummary[] | null>(null);
  const [worldError, setWorldError] = useState<string | null>(null);
  const [characters, setCharacters] = useState<CharacterSummary[] | null>(null);
  const [charactersError, setCharactersError] = useState<string | null>(null);
  const sideSeq = useRef(0);

  // 加载 work
  useEffect(() => {
    if (!workId) return;
    let alive = true;
    setWork(null);
    setError(null);
    // 保存状态属于上一部作品，切换时不能留给新作品
    setSaveError(null);
    setSaveState("idle");
    apiWorks
      .detail(workId)
      .then((w) => {
        if (!alive) return;
        setWork(w);
        setDraft({
          coreDesire: w.core.desire ?? "",
          coreObstacle: w.core.obstacle ?? "",
          coreFlaw: w.core.flaw ?? "",
          coreConflict: w.core.conflict ?? "",
          coreCost: w.core.cost ?? "",
        });
      })
      .catch((e) => {
        if (!alive) return;
        setError(formatApiError(e, { fallback: "故事内核加载失败" }));
      });
    return () => {
      alive = false;
    };
  }, [workId]);

  // 加载边栏三块。抽成函数是为了让「重试」和首次加载走同一条路径；
  // 请求序号保证切作品后旧作品的慢响应不会写进新作品的边栏
  const loadSidebar = useCallback(async () => {
    if (!workId) return;
    const seq = ++sideSeq.current;
    setChapters(null);
    setChaptersError(null);
    setWorldRules(null);
    setWorldError(null);
    setCharacters(null);
    setCharactersError(null);
    const [chapterRes, world, chars] = await Promise.allSettled([
      apiChapters.listByWork(workId),
      apiWorldEntries.list(workId),
      apiCharacters.list(workId),
    ]);
    if (seq !== sideSeq.current) return;
    if (chapterRes.status === "fulfilled") {
      setChapters({
        done: chapterRes.value.chapters.filter((c) => c.status === "done")
          .length,
        total: chapterRes.value.chapters.length,
        volumes: chapterRes.value.volumes.length,
      });
    } else {
      setChaptersError(
        formatApiError(chapterRes.reason, { fallback: "大纲进度加载失败" }),
      );
    }
    if (world.status === "fulfilled") setWorldRules(world.value);
    else {
      setWorldError(
        formatApiError(world.reason, { fallback: "世界规则加载失败" }),
      );
    }
    if (chars.status === "fulfilled") setCharacters(chars.value);
    else {
      setCharactersError(
        formatApiError(chars.reason, { fallback: "人物列表加载失败" }),
      );
    }
  }, [workId]);

  useEffect(() => {
    void loadSidebar();
  }, [loadSidebar]);

  // 防抖保存
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const baselineRef = useRef<CoreDraft | null>(null);
  // 卸载 / 切作品时的 cleanup 只能读 ref：闭包里的 state 永远停在注册那一刻
  const workIdRef = useRef(workId);
  workIdRef.current = workId;
  // 请求序号：切作品或更晚的保存已返回时，用它丢弃过期响应
  const saveSeqRef = useRef(0);

  useEffect(() => {
    if (work) {
      baselineRef.current = coreOf(work);
    }
  }, [work]);

  /** 编辑框相对 baseline 的未落库改动；null = 没有 */
  const pendingDiff = useCallback((): CoreDiff | null => {
    const baseline = baselineRef.current;
    if (!baseline) return null;
    return buildCoreDiff(draftRef.current, baseline);
  }, []);

  // 只依赖 ref 与 setState，因此引用恒定；卸载 cleanup 与事件监听都依赖这一点
  const flushSave = useCallback(
    async (targetWorkId: string, opts?: { keepalive?: boolean }) => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const diff = pendingDiff();
      const isCurrent = () => workIdRef.current === targetWorkId;
      if (!diff) {
        if (isCurrent()) setSaveState("saved");
        return;
      }
      const seq = ++saveSeqRef.current;
      if (isCurrent()) {
        setSaveState("saving");
        setSaveError(null);
      }
      try {
        // keepalive 让请求在 document 销毁后继续发送，但只有底层 api.patch 透传 init
        const updated = opts?.keepalive
          ? await api.patch<WorkDetail>(`/works/${targetWorkId}`, diff, {
              keepalive: true,
            })
          : await apiWorks.update(targetWorkId, diff);
        if (seq !== saveSeqRef.current || !isCurrent()) return;
        baselineRef.current = coreOf(updated);
        setWork(updated);
        setSaveState("saved");
      } catch (e) {
        if (seq !== saveSeqRef.current || !isCurrent()) return;
        setSaveState("error");
        setSaveError(formatApiError(e, { fallback: "保存失败，请重试" }));
      }
    },
    [pendingDiff],
  );

  const handleField = (key: CoreFieldKey, value: string) => {
    // 同步更新 ref：卸载 cleanup 可能早于下一次 render
    const next = { ...draftRef.current, [key]: value };
    draftRef.current = next;
    setDraft(next);
    setSaveState("dirty");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const id = workIdRef.current;
      if (id) void flushSave(id);
    }, 800);
  };

  // 切作品 / 离开路由前补发最后一次编辑。cleanup 里的 workId 是切换前的那个，
  // 正好是这份 draft 该写回的作品；一并走 keepalive，因为组件卸载后
  // useUnsavedGuard 的监听器也已注销，此时再关页面就没人兜底了
  useEffect(() => {
    if (!workId) return;
    return () => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      if (pendingDiff()) void flushSave(workId, { keepalive: true });
    };
  }, [workId, pendingDiff, flushSave]);

  const hasUnsaved = useCallback(() => pendingDiff() !== null, [pendingDiff]);
  const flushOnUnload = useCallback(() => {
    const id = workIdRef.current;
    if (id) void flushSave(id, { keepalive: true });
  }, [flushSave]);

  useUnsavedGuard({ hasUnsaved, onFlush: flushOnUnload });

  if (!workId) return <NoWorkShell />;
  if (!work) {
    if (error) return <LoadingShell hint={error} />;
    return <LoadingShell hint="正在加载故事内核…" />;
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 gap-2 p-2">
      <SubNavHint>{renderSaveHint(saveState)}</SubNavHint>

      <div className="flex-1 grid grid-cols-12 gap-2 min-h-0">
        {/* 左：故事内核 5 字段 */}
        <section className="col-span-5 bg-panel rounded-xl shadow-sm overflow-hidden flex flex-col">
          <ScrollArea className="flex-1 min-h-0" viewportClassName="p-5">
            {saveError && (
              <div className="mb-4 rounded-lg border border-danger/30 bg-danger/5 p-3">
                <div className="flex items-start gap-2">
                  <p className="flex-1 text-[12px] text-danger leading-relaxed">
                    保存失败：{saveError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void flushSave(workId)}
                    disabled={saveState === "saving"}
                    className="shrink-0 h-7 px-2.5 rounded-md border border-danger/40 text-[11.5px] text-danger hover:bg-danger/10 disabled:opacity-50"
                  >
                    {saveState === "saving" ? "重试中…" : "立即重试"}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] text-text-mute leading-relaxed">
                  内容仍在编辑框里，继续输入会自动重试。
                </p>
              </div>
            )}
            <div className="flex items-center gap-2 mb-1">
              <IconTarget width={16} height={16} className="text-brand" />
              <h2 className="text-[15px] font-semibold">故事内核卡</h2>
            </div>
            <p className="text-[12px] text-text-mute mb-4">
              一切剧情的根基。修改会自动保存。
            </p>

            <div className="space-y-3">
              {CORE_FIELDS.map((f) => (
                <CoreField
                  key={f.key}
                  label={f.label}
                  placeholder={f.placeholder}
                  value={draft[f.key]}
                  accent={"accent" in f ? f.accent : undefined}
                  onChange={(v) => handleField(f.key, v)}
                />
              ))}
            </div>

            <div className="mt-5 p-3 rounded-lg bg-brand-soft/50 border border-brand-soft">
              <div className="flex items-center gap-1.5 mb-1.5">
                <IconLightning width={12} height={12} className="text-brand" />
                <span className="text-[12px] font-semibold text-brand">
                  张力体检
                </span>
              </div>
              <ul className="text-[12px] text-text-soft space-y-1">
                <li className="flex gap-2">
                  {/* 没达标还画绿勾，等于一边劝告一边说"没问题" */}
                  {countFilled(draft) >= 3 ? (
                    <IconCheckCircle
                      width={12}
                      height={12}
                      className="text-success mt-0.5 shrink-0"
                    />
                  ) : (
                    <IconAlertTriangle
                      width={12}
                      height={12}
                      className="text-warn-strong mt-0.5 shrink-0"
                    />
                  )}
                  {countFilled(draft) >= 3
                    ? "三项以上已填写，张力骨架基本成立"
                    : `已填 ${countFilled(draft)} / 5 项，建议至少填写 3 项以建立基础张力`}
                </li>
                <li className="flex gap-2 items-start">
                  <IconLightning
                    width={12}
                    height={12}
                    className="text-brand mt-0.5 shrink-0"
                  />
                  <span>
                    要看 AI 给出的整本书张力 / 一致性 / 节奏 / 内核分析，去
                    <Link
                      href={`/analyze?work=${workId}`}
                      className="ml-1 text-brand hover:underline font-medium"
                    >
                      体检报告 →
                    </Link>
                  </span>
                </li>
              </ul>
            </div>
          </ScrollArea>
        </section>

        {/* 中：人物关系图（C4.3-C4.5） */}
        <section className="col-span-4 bg-panel rounded-xl shadow-sm p-5 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold">人物关系图</h2>
              <span className="text-[11px] text-text-mute">
                {characters ? `${characters.length} 位角色` : "…"}
              </span>
            </div>
            <Link
              href={`/characters?work=${workId}`}
              className="text-[11.5px] text-brand hover:underline"
            >
              管理人物
            </Link>
          </div>
          <ScrollArea className="flex-1 min-h-0" viewportClassName="pr-1">
            {charactersError ? (
              <SideError
                message={charactersError}
                onRetry={() => void loadSidebar()}
              />
            ) : characters === null ? (
              <p className="text-[12px] text-text-mute py-6 text-center">
                正在加载人物…
              </p>
            ) : (
              // key 让切作品时整图重挂载，聚焦 / 缩放 / 视图偏好不会串到下一部作品
              <RelationGraph
                key={workId}
                workId={workId}
                characters={characters}
              />
            )}
          </ScrollArea>
        </section>

        {/* 右：世界规则 + 大纲入口 */}
        <section className="col-span-3 flex flex-col gap-2 min-h-0">
          <div className="bg-panel rounded-xl shadow-sm flex-1 overflow-hidden flex flex-col">
            <ScrollArea className="flex-1 min-h-0" viewportClassName="p-4">
              <div className="flex items-center gap-2 mb-3">
                <IconGlobe width={14} height={14} className="text-blue-500" />
                <h2 className="text-[14px] font-semibold">世界规则</h2>
              </div>
              <div className="space-y-3">
                {worldError ? (
                  <SideError
                    message={worldError}
                    onRetry={() => void loadSidebar()}
                  />
                ) : worldRules === null ? (
                  <p className="text-[12px] text-text-mute">加载中…</p>
                ) : worldRules.length === 0 ? (
                  <p className="text-[12px] text-text-mute leading-relaxed">
                    尚未设定世界规则，去
                    <Link
                      href={`/world?work=${workId}`}
                      className="text-brand hover:underline mx-1"
                    >
                      世界观页
                    </Link>
                    创建。
                  </p>
                ) : (
                  worldRules.slice(0, 4).map((e) => (
                    <Rule
                      key={e.id}
                      title={e.title}
                      desc={e.summary || e.desc || "—"}
                      catLabel={WORLD_CATEGORY_META[e.category]?.name ?? "—"}
                    />
                  ))
                )}
              </div>
              {worldRules && worldRules.length > 4 && (
                <Link
                  href={`/world?work=${workId}`}
                  className="mt-4 block w-full text-center py-2 border border-border rounded-md text-[12px] text-text-soft hover:text-brand hover:border-brand"
                >
                  查看全部 {worldRules.length} 条规则
                </Link>
              )}
            </ScrollArea>
          </div>

          <div className="bg-panel rounded-xl shadow-sm p-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <IconOutline
                  width={14}
                  height={14}
                  className="text-purple-500"
                />
                <h2 className="text-[14px] font-semibold">大纲进度</h2>
              </div>
              <Link
                href={`/outline?work=${workId}`}
                className="text-[11.5px] text-brand hover:underline"
              >
                展开
              </Link>
            </div>
            {chaptersError ? (
              <SideError
                message={chaptersError}
                onRetry={() => void loadSidebar()}
              />
            ) : chapters ? (
              <div className="text-[12px] space-y-2">
                {chapters.total === 0 ? (
                  <p className="text-[12px] text-text-mute leading-relaxed">
                    尚无章节。共 {chapters.volumes} 卷，去
                    <Link
                      href={`/outline?work=${workId}`}
                      className="text-brand hover:underline mx-1"
                    >
                      大纲页
                    </Link>
                    规划第一章。
                  </p>
                ) : (
                  <ProgressLine
                    label="章节完成度"
                    done={chapters.done}
                    total={chapters.total}
                  />
                )}
                <p className="text-[11px] text-text-mute leading-relaxed">
                  共 {chapters.volumes} 卷 · 目标 {formatWords(work.targetWords)}字
                  ，已写 {formatWords(work.words)}字。
                </p>
              </div>
            ) : (
              <p className="text-[12px] text-text-mute">加载中…</p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

/** 与后端 `@Length(0, 500)` 对齐 */
const CORE_FIELD_MAX = 500;

function CoreField({
  label,
  value,
  placeholder,
  accent,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  accent?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <div
      // 强调用角标表达，不用紫框：紫框和「正在输入」的焦点样式一模一样，
      // 核心冲突这一格看起来永远处于选中状态
      className="rounded-lg border p-3 transition-colors border-border bg-bg/40 focus-within:border-brand"
    >
      <div className="text-[11.5px] text-text-mute mb-1.5 flex items-center gap-1.5">
        <IconBookmark
          width={11}
          height={11}
          className={accent ? "text-brand" : "text-text-mute"}
        />
        {label}
        {accent && (
          <span className="px-1.5 py-px rounded bg-brand-soft text-brand text-[10px] leading-4">
            全书主轴
          </span>
        )}
        {/* 撞上限时输入会被静默吞掉，得让用户看见自己写到哪了 */}
        <span
          className={`ml-auto text-[10.5px] ${
            value.length >= CORE_FIELD_MAX ? "text-danger" : "text-text-mute"
          }`}
        >
          {value.length}/{CORE_FIELD_MAX}
        </span>
      </div>
      <textarea
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-transparent text-[13px] text-text leading-relaxed resize-y outline-none placeholder:text-text-mute"
        rows={3}
        maxLength={CORE_FIELD_MAX}
      />
    </div>
  );
}

/** 边栏某一块加载失败时的行内错误 + 重试（空态与失败态必须长得不一样） */
function SideError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <p className="text-[12px] text-danger leading-relaxed">
      {message}
      <button onClick={onRetry} className="ml-1 text-brand hover:underline">
        重试
      </button>
    </p>
  );
}

function Rule({
  title,
  desc,
  catLabel,
}: {
  title: string;
  desc: string;
  catLabel: string;
}) {
  return (
    <div className="text-[12px]">
      <div className="flex items-center gap-1.5 mb-0.5">
        <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
        <span className="font-medium text-text">{title}</span>
        <span className="ml-auto text-[10px] text-text-mute">{catLabel}</span>
      </div>
      <div className="text-text-soft pl-3 leading-relaxed line-clamp-2">{desc}</div>
    </div>
  );
}

function ProgressLine({
  label,
  total,
  done,
}: {
  label: string;
  total: number;
  done: number;
}) {
  const p = total > 0 ? (done / total) * 100 : 0;
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <span className="text-text-soft">{label}</span>
        <span className="text-text-mute text-[11px]">
          {done}/{total}
        </span>
      </div>
      <div className="h-1.5 bg-bg rounded-full overflow-hidden">
        <div className="h-full bg-brand rounded-full" style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

function countFilled(d: CoreDraft): number {
  return (Object.keys(d) as CoreFieldKey[]).filter((k) => d[k].trim().length > 0).length;
}

function coreOf(w: WorkDetail): CoreDraft {
  return {
    coreDesire: w.core.desire ?? "",
    coreObstacle: w.core.obstacle ?? "",
    coreFlaw: w.core.flaw ?? "",
    coreConflict: w.core.conflict ?? "",
    coreCost: w.core.cost ?? "",
  };
}

function buildCoreDiff(cur: CoreDraft, baseline: CoreDraft): CoreDiff | null {
  const diff: CoreDiff = {};
  let dirty = false;
  (Object.keys(cur) as CoreFieldKey[]).forEach((k) => {
    if (cur[k] !== baseline[k]) {
      diff[k] = cur[k].length > 0 ? cur[k] : null;
      dirty = true;
    }
  });
  return dirty ? diff : null;
}

function renderSaveHint(s: SaveState): string {
  switch (s) {
    case "dirty":
      return "正在编辑…";
    case "saving":
      return "保存中…";
    case "saved":
      return "已保存";
    case "error":
      return "保存失败，可在左栏重试";
    default:
      return "构思阶段决定一本书的天花板";
  }
}

function NoWorkShell() {
  return (
    <div className="flex-1 grid place-items-center p-8">
      <div className="max-w-sm text-center">
        <h2 className="text-[18px] font-semibold mb-2">需要先选择一部作品</h2>
        <p className="text-[13px] text-text-mute mb-5 leading-relaxed">
          故事内核按作品维度展示。请从「我的小说」选择作品后再进入构思页。
        </p>
        <Link
          href="/works"
          className="inline-flex items-center justify-center h-9 px-5 rounded-lg bg-brand text-white text-[13px] font-medium hover:bg-brand-strong"
        >
          打开我的小说
        </Link>
      </div>
    </div>
  );
}

function LoadingShell({ hint }: { hint: string }) {
  return (
    <div className="flex-1 grid place-items-center text-text-mute text-[13px]">
      {hint}
    </div>
  );
}
