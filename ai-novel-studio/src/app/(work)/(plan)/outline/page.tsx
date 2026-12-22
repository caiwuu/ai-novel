"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { SubNavHint } from "@/components/SubNav";
import {
  IconPlus,
  IconCheckCircle,
  IconEdit,
  IconMore,
} from "@/components/icons";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  apiChapters,
  apiVolumes,
  type ChapterSummary,
  type VolumeSummary,
} from "@/lib/api";
import { errorCodeOf, formatApiError } from "@/lib/format-error";
import { chapterLabel, chapterTitleBody } from "@/lib/chapter-label";
import {
  DeleteVolumeDialog,
  VolumeFormDialog,
} from "@/components/VolumeDialogs";
import type { ChapterStatus } from "@ai-novel/shared";
import { SceneBoard } from "@/components/outline/SceneBoard";
import { StructureView } from "@/components/outline/StructureView";
import { useToolsHost } from "@/components/tools/ToolsHost";

const VIEW_MODE_KEY = "ai-novel-outline-view";
type View = "chapter" | "volume" | "scene" | "structure";

const STATUS_MAP: Record<ChapterStatus, { label: string; color: string }> = {
  done: {
    label: "已完成",
    color: "bg-success/10 text-success",
  },
  writing: {
    label: "正在写",
    color: "bg-brand-soft text-brand",
  },
  draft: {
    label: "草稿",
    color: "bg-bg text-text-mute",
  },
  planned: {
    label: "待规划",
    color: "bg-warn/10 text-warn-strong",
  },
};

const DOT_COLOR_MAP: Record<ChapterStatus, string> = {
  done: "bg-success",
  writing: "bg-brand ring-2 ring-brand/30 scale-125",
  draft: "bg-text-mute",
  planned: "bg-warn",
};

export default function OutlinePage() {
  return (
    <Suspense fallback={<LoadingShell hint="正在加载大纲…" />}>
      <OutlineInner />
    </Suspense>
  );
}

function OutlineInner() {
  const searchParams = useSearchParams();
  const workId = searchParams.get("work");
  const [volumes, setVolumes] = useState<VolumeSummary[] | null>(null);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  // 从 localStorage 恢复放在 effect 里会先渲染一帧"章视图"再翻转，
  // 卷视图用户每次进页都要闪一下。这个子树因 useSearchParams 不参与 SSR，
  // 惰性初始化不会造成 hydration 不一致。
  const [view, setView] = useState<View>(() => {
    if (typeof window === "undefined") return "chapter";
    const v = window.localStorage.getItem(VIEW_MODE_KEY);
    return v === "volume" || v === "scene" || v === "structure" ? v : "chapter";
  });
  // 切作品时旧作品的慢响应不能覆盖新作品的数据
  const loadSeq = useRef(0);

  // 编辑/创建/删除对话框
  const [creatingVolume, setCreatingVolume] = useState(false);
  const [editingVolume, setEditingVolume] = useState<VolumeSummary | null>(
    null,
  );
  const [pendingDeleteVolume, setPendingDeleteVolume] =
    useState<VolumeSummary | null>(null);

  const switchView = (v: View) => {
    setView(v);
    localStorage.setItem(VIEW_MODE_KEY, v);
  };

  const reload = useCallback(async () => {
    if (!workId) return;
    const seq = ++loadSeq.current;
    setError(null);
    try {
      const [vols, chs] = await Promise.all([
        apiVolumes.listByWork(workId),
        apiChapters.listByWork(workId),
      ]);
      if (seq !== loadSeq.current) return;
      setVolumes(vols);
      setChapters(chs.chapters);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setError(formatApiError(e, { fallback: "大纲加载失败" }));
    }
  }, [workId]);

  useEffect(() => {
    if (!workId) return;
    setVolumes(null);
    void reload();
  }, [workId, reload]);

  // 规划后续章节是新书最自然的下一步，入口不能只藏在工作台
  const { open: openTool, host: toolsHost } = useToolsHost({
    defaultWorkId: workId ?? undefined,
    onImported: () => void reload(),
  });

  const volumesWithChapters = useMemo(() => {
    if (!volumes) return [];
    return volumes.map((v) => ({
      ...v,
      chapters: chapters
        .filter((c) => c.volumeId === v.id)
        .sort((a, b) => a.order - b.order),
    }));
  }, [volumes, chapters]);

  const totalDone = chapters.filter((c) => c.status === "done").length;
  const totalChapters = chapters.length;

  if (!workId) return <NoWorkShell />;
  if (volumes === null) {
    if (error) {
      return (
        <div className="flex-1 grid place-items-center p-8">
          <div className="max-w-sm text-center">
            <p className="text-[13px] text-danger leading-relaxed">{error}</p>
            <button
              onClick={() => void reload()}
              className="mt-3 h-8 px-4 rounded-lg bg-brand text-white text-[12.5px] hover:bg-brand-strong"
            >
              重试
            </button>
          </div>
        </div>
      );
    }
    return <LoadingShell hint="正在加载大纲…" />;
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 gap-2 p-2">
      <SubNavHint>鸟瞰式大纲：以卷与章为单位查看进度</SubNavHint>

      <ScrollArea className="flex-1 min-h-0">
        <div className="bg-panel rounded-xl shadow-sm p-5 mb-2 flex items-center justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            {/* 卷数可以是 1 也可以是 7，写死"三幕"只在恰好三卷时才成立 */}
            <h1 className="text-[15px] font-semibold">全书结构总览</h1>
            <p className="text-[12px] text-text-mute mt-0.5">
              共 {volumes.length} 卷 {totalChapters} 章 · 已完成 {totalDone} 章
              {totalChapters > 0 && ` · 完成度 ${Math.round((totalDone / totalChapters) * 100)}%`}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <div className="flex items-center gap-0.5 p-0.5 bg-bg rounded-md shrink-0">
              {(
                [
                  { key: "chapter", label: "章视图" },
                  { key: "volume", label: "卷视图" },
                  { key: "scene", label: "场景视图" },
                  { key: "structure", label: "结构视图" },
                ] as const
              ).map((v) => {
                const active = view === v.key;
                return (
                  <button
                    key={v.key}
                    onClick={() => switchView(v.key)}
                    className={`px-3 h-7 text-[12px] rounded transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? "bg-panel text-brand font-medium shadow-sm ring-1 ring-brand/30"
                        : "text-text-soft hover:text-text"
                    }`}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
            {workId && (
              <button
                onClick={() => openTool("outline_gen", workId)}
                className="text-[12px] px-3 py-1.5 border border-brand/40 text-brand hover:bg-brand-soft rounded-md whitespace-nowrap shrink-0"
              >
                AI 规划后续章节
              </button>
            )}
            <button
              onClick={() => setCreatingVolume(true)}
              className="text-[12px] px-3 py-1.5 bg-brand text-white hover:bg-brand-strong rounded-md flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <IconPlus width={12} height={12} />
              新建卷
            </button>
          </div>
        </div>
        {toolsHost}

        {volumesWithChapters.length === 0 && (
          <div className="bg-panel rounded-xl shadow-sm p-10 text-center">
            <p className="text-[13px] text-text-soft">还没有任何卷。</p>
            <p className="text-[12px] text-text-mute mt-1 leading-relaxed">
              用右上角「新建卷」搭出结构，或直接去写作页开写——第一卷会自动创建。
            </p>
            <button
              onClick={() => setCreatingVolume(true)}
              className="mt-4 inline-flex items-center gap-1 h-9 px-4 rounded-lg bg-brand text-white text-[12.5px] font-medium hover:bg-brand-strong"
            >
              <IconPlus width={12} height={12} />
              新建卷
            </button>
          </div>
        )}

        {view === "structure" ? (
          <StructureView volumes={volumesWithChapters} workId={workId} />
        ) : view === "scene" ? (
          // 场景视图：改稿的操作单位是场，章视图做不了跨章调结构
          <SceneBoard
            workId={workId}
            chapters={chapters}
            onChanged={() => void reload()}
          />
        ) : view === "chapter" ? (
          <ChapterView
            volumes={volumesWithChapters}
            workId={workId}
            onEditVolume={setEditingVolume}
            onDeleteVolume={setPendingDeleteVolume}
          />
        ) : (
          <VolumeView
            volumes={volumesWithChapters}
            workId={workId}
            onEditVolume={setEditingVolume}
            onDeleteVolume={setPendingDeleteVolume}
          />
        )}
      </ScrollArea>

      {creatingVolume && (
        <VolumeFormDialog
          mode="create"
          onClose={() => setCreatingVolume(false)}
          onSubmit={async (input) => {
            await apiVolumes.create(workId, input);
            setCreatingVolume(false);
            await reload();
          }}
        />
      )}
      {editingVolume && (
        <VolumeFormDialog
          mode="edit"
          initial={editingVolume}
          onClose={() => setEditingVolume(null)}
          onSubmit={async (input) => {
            await apiVolumes.update(editingVolume.id, input);
            setEditingVolume(null);
            await reload();
          }}
        />
      )}
      {pendingDeleteVolume && (
        <DeleteVolumeDialog
          volume={pendingDeleteVolume}
          chapterCount={pendingDeleteVolume.chapterCount}
          onClose={() => setPendingDeleteVolume(null)}
          onConfirm={async () => {
            const res = await apiVolumes.remove(pendingDeleteVolume.id);
            setPendingDeleteVolume(null);
            await reload();
            return res;
          }}
        />
      )}
    </div>
  );
}

type VolumeWithChapters = VolumeSummary & { chapters: ChapterSummary[] };

interface VolumeActionsProps {
  onEditVolume: (v: VolumeSummary) => void;
  onDeleteVolume: (v: VolumeSummary) => void;
}

function ChapterView({
  volumes,
  workId,
  onEditVolume,
  onDeleteVolume,
}: {
  volumes: VolumeWithChapters[];
  workId: string;
} & VolumeActionsProps) {
  return (
    <div className="space-y-3">
      {volumes.map((vol) => (
        <section key={vol.id} className="bg-panel rounded-xl shadow-sm p-5">
          <VolumeHeader
            vol={vol}
            onEditVolume={onEditVolume}
            onDeleteVolume={onDeleteVolume}
          />
          <div className="grid grid-cols-4 gap-2.5">
            {vol.chapters.map((ch) => (
              <ChapterCardView key={ch.id} ch={ch} workId={workId} />
            ))}
            <AddChapterCard
              workId={workId}
              volumeId={vol.id}
              volumeTitle={vol.title}
              className={vol.chapters.length === 0 ? "col-span-4" : ""}
            />
          </div>
        </section>
      ))}
    </div>
  );
}

function VolumeView({
  volumes,
  workId,
  onEditVolume,
  onDeleteVolume,
}: {
  volumes: VolumeWithChapters[];
  workId: string;
} & VolumeActionsProps) {
  return (
    <div className="space-y-3">
      {volumes.map((vol) => (
        <section key={vol.id} className="bg-panel rounded-xl shadow-sm p-5">
          <VolumeHeader
            vol={vol}
            onEditVolume={onEditVolume}
            onDeleteVolume={onDeleteVolume}
          />
          <VolumeTimeline
            chapters={vol.chapters}
            workId={workId}
            volumeId={vol.id}
            volumeTitle={vol.title}
          />
          <div className="mt-3 flex items-center gap-3 text-[10.5px] text-text-mute">
            <Legend color="bg-success" label="已完成" />
            <Legend color="bg-brand" label="正在写" />
            <Legend color="bg-text-mute" label="草稿" />
            <Legend color="bg-warn" label="待规划" />
          </div>
        </section>
      ))}
    </div>
  );
}

function VolumeHeader({
  vol,
  onEditVolume,
  onDeleteVolume,
}: {
  vol: VolumeWithChapters;
} & VolumeActionsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const done = vol.chapters.filter((c) => c.status === "done").length;
  // 空卷不能算百分比，也不该显示 0%——那看起来像"写了但一章没完成"
  const percent =
    vol.chapters.length > 0
      ? Math.round((done / vol.chapters.length) * 100)
      : null;
  return (
    <div className="flex items-start justify-between mb-3 gap-3">
      <div className="flex-1 min-w-0">
        <h2 className="text-[15px] font-semibold">{vol.title}</h2>
        {vol.description && (
          <p className="text-[12px] text-text-soft mt-1 leading-relaxed line-clamp-2">
            {vol.description}
          </p>
        )}
        <p className="text-[11.5px] text-text-mute mt-1">
          目标 {vol.targetChapters ?? "—"} 章
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <span className="text-[12px] text-text-mute">
          {vol.chapters.length === 0
            ? "本卷暂无章节"
            : `${done}/${vol.chapters.length} 章 · ${percent}%`}
        </span>
        <div className="relative">
          <button
            onClick={() => setMenuOpen((s) => !s)}
            onBlur={() => setTimeout(() => setMenuOpen(false), 150)}
            className="w-7 h-7 grid place-items-center rounded-md text-text-mute hover:bg-bg"
            aria-label="卷操作"
          >
            <IconMore width={14} height={14} />
          </button>
          {menuOpen && (
            <div className="absolute right-0 top-8 z-10 w-32 bg-panel border border-border rounded-lg shadow-lg py-1 text-[12.5px]">
              <button
                onMouseDown={(e) => {
                  e.preventDefault();
                  setMenuOpen(false);
                  onEditVolume(vol);
                }}
                className="w-full text-left px-3 py-1.5 text-text-soft hover:bg-bg"
              >
                编辑卷
              </button>
              <button
                onMouseDown={(e) => {
                  e.preventDefault();
                  setMenuOpen(false);
                  onDeleteVolume(vol);
                }}
                className="w-full text-left px-3 py-1.5 text-danger hover:bg-danger/10"
              >
                删除卷
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function VolumeTimeline({
  chapters,
  workId,
  volumeId,
  volumeTitle,
}: {
  chapters: ChapterSummary[];
  workId: string;
  volumeId: string;
  volumeTitle: string;
}) {
  if (chapters.length === 0) {
    return (
      <div className="py-4 flex items-center gap-3">
        <span className="text-[12px] text-text-mute">本卷暂无章节</span>
        <AddChapterButton
          workId={workId}
          volumeId={volumeId}
          volumeTitle={volumeTitle}
        />
      </div>
    );
  }
  return (
    <div className="relative h-12">
      <div className="absolute left-0 right-0 top-1/2 h-px bg-border" />
      <div className="relative h-full flex items-center justify-between">
        {chapters.map((ch) => (
          <Link
            key={ch.id}
            href={`/write?work=${workId}&chapter=${ch.id}`}
            title={`${chapterLabel(ch.number, ch.title)}`}
            className="relative group flex flex-col items-center"
          >
            <span
              className={`w-2.5 h-2.5 rounded-full transition-transform group-hover:scale-150 ${DOT_COLOR_MAP[ch.status]}`}
            />
            <span className="absolute -top-5 text-[10px] text-text-mute opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
              第{ch.number}章
            </span>
            <span className="absolute top-5 text-[10px] text-text-soft opacity-0 group-hover:opacity-100 transition-opacity max-w-[100px] truncate">
              {ch.title}
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}

/**
 * 「添加章节」必须真的在这一卷里建章。
 *
 * 之前只是 `<Link href="/write?work=">`：不带 volumeId，后端 create 会默认挂到
 * order 最小的那一卷——在"卷三"里点，章节进的是"卷一"。
 */
function useCreateChapter(workId: string, volumeId: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const ch = await apiChapters.create(workId, { volumeId });
      // 建完直接进写作页；本页会在返回时重新加载，不必额外刷新
      router.push(`/write?work=${workId}&chapter=${ch.id}`);
    } catch (e) {
      setError(formatApiError(e, { fallback: "新建章节失败" }));
      setBusy(false);
    }
  };

  return { create, busy, error };
}

function AddChapterCard({
  workId,
  volumeId,
  volumeTitle,
  className = "",
}: {
  workId: string;
  volumeId: string;
  volumeTitle: string;
  className?: string;
}) {
  const { create, busy, error } = useCreateChapter(workId, volumeId);
  return (
    <button
      onClick={() => void create()}
      disabled={busy}
      title={`在「${volumeTitle}」末尾新建一章`}
      className={`rounded-lg border-2 border-dashed border-border hover:border-brand hover:bg-brand-soft/30 text-text-mute hover:text-brand py-6 flex flex-col items-center justify-center gap-1 text-[12px] transition-colors disabled:opacity-60 ${className}`}
    >
      <IconPlus width={14} height={14} />
      {busy ? "创建中…" : "添加章节"}
      {error && <span className="text-[10.5px] text-danger px-2">{error}</span>}
    </button>
  );
}

function AddChapterButton({
  workId,
  volumeId,
  volumeTitle,
}: {
  workId: string;
  volumeId: string;
  volumeTitle: string;
}) {
  const { create, busy, error } = useCreateChapter(workId, volumeId);
  return (
    <span className="flex items-center gap-2">
      <button
        onClick={() => void create()}
        disabled={busy}
        title={`在「${volumeTitle}」末尾新建一章`}
        className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-dashed border-border text-[11.5px] text-text-mute hover:text-brand hover:border-brand disabled:opacity-60"
      >
        <IconPlus width={11} height={11} />
        {busy ? "创建中…" : "添加第一章"}
      </button>
      {error && <span className="text-[11px] text-danger">{error}</span>}
    </span>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className={`w-2 h-2 rounded-full ${color}`} />
      {label}
    </span>
  );
}

function ChapterCardView({
  ch,
  workId,
}: {
  ch: ChapterSummary;
  workId: string;
}) {
  const s = STATUS_MAP[ch.status];
  // 本章计划可以直接在卡片上改：大纲页就是排计划的地方，之前整张卡是个链接，
  // 想改一句计划得跳进写作页、找到标题下那一行再改
  const [goal, setGoal] = useState(ch.goal ?? "");
  const [version, setVersion] = useState(ch.version);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const href = `/write?work=${workId}&chapter=${ch.id}`;

  const save = async () => {
    const next = draft.trim();
    if (busy) return;
    if (next === goal.trim()) {
      setEditing(false);
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const updated = await apiChapters.update(ch.id, {
        goal: next.length ? next : null,
        version,
      });
      setGoal(updated.goal ?? "");
      setVersion(updated.version);
      setEditing(false);
    } catch (e) {
      setErr(
        errorCodeOf(e) === "CHAPTER_VERSION_CONFLICT"
          ? "这章刚在别处改过，刷新页面后再改"
          : formatApiError(e, { fallback: "保存失败" }),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="group rounded-lg border border-border p-3 bg-panel hover:border-brand/60 hover:shadow-sm transition-all flex flex-col gap-2 min-h-[120px]">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-text-mute">第{ch.number}章</span>
        <span className={`text-[10px] px-1.5 py-0.5 rounded ${s.color}`}>
          {ch.status === "done" && (
            <IconCheckCircle width={10} height={10} className="inline mr-0.5" />
          )}
          {s.label}
        </span>
      </div>
      <Link
        href={href}
        className="text-[13px] font-medium text-text leading-snug line-clamp-2 hover:text-brand"
        title="打开写作"
      >
        {chapterTitleBody(ch.title) || `第${ch.number}章`}
      </Link>
      {editing ? (
        <div className="flex-1 flex flex-col gap-1">
          <textarea
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
            }}
            rows={5}
            maxLength={2000}
            placeholder="这一章发生什么、停在哪个悬念"
            className="w-full flex-1 px-2 py-1.5 rounded-md border border-brand bg-panel text-[12px] leading-relaxed outline-none resize-y"
          />
          {err && <div className="text-[11px] text-danger">{err}</div>}
          <div className="flex items-center gap-1.5 justify-end">
            <span className="mr-auto text-[10.5px] text-text-mute">⌘/Ctrl + 回车保存</span>
            <button
              onClick={() => setEditing(false)}
              className="h-6 px-2 text-[11px] text-text-mute hover:text-text"
            >
              取消
            </button>
            <button
              onClick={() => void save()}
              disabled={busy}
              className="h-6 px-2.5 rounded bg-brand text-white text-[11px] disabled:opacity-50"
            >
              {busy ? "…" : "保存"}
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => {
            setDraft(goal);
            setEditing(true);
          }}
          title="点击修改本章计划"
          className="text-left text-[11.5px] text-text-soft leading-relaxed line-clamp-3 flex-1 rounded hover:bg-bg/60 -mx-1 px-1"
        >
          {goal || <span className="text-text-mute">＋ 写下本章计划</span>}
        </button>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-text-mute">
        {/* 字数以前用闪电图标，紧邻的冲突分又是 ⚡，两个闪电两种含义 */}
        <span className="flex items-center gap-0.5" title="本章字数">
          <IconEdit width={10} height={10} className="text-text-mute" />
          {ch.wordCount} 字
        </span>
        {/* C7.3 量化指标（chapter_check 体检产物，未体检不显示） */}
        {ch.conflictScore != null && (
          <span title="冲突强度（0-10）" className="flex items-center gap-0.5">
            ⚡{ch.conflictScore}
          </span>
        )}
        {ch.excitementCount != null && (
          <span
            title="本章爽点次数（章节体检统计，0-20）"
            className="flex items-center gap-0.5"
          >
            ★{ch.excitementCount} 次
          </span>
        )}
        {ch.flags.map((f) => (
          <span
            key={f}
            className={`px-1.5 py-0.5 rounded ${
              f === "fire" ? "bg-pink-50 text-pink-500" : "bg-warn/10 text-warn-strong"
            }`}
          >
            {f === "fire" ? "高潮" : "需关注"}
          </span>
        ))}
      </div>
    </div>
  );
}

function NoWorkShell() {
  return (
    <div className="flex-1 grid place-items-center p-8">
      <div className="max-w-sm text-center">
        <h2 className="text-[18px] font-semibold mb-2">需要先选择一部作品</h2>
        <p className="text-[13px] text-text-mute mb-5 leading-relaxed">
          大纲按作品维度展示。请从「我的小说」选择作品后再进入大纲页。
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

