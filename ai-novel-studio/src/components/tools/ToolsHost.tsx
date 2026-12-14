"use client";

/**
 * §M7.3 工作台 4 个 AI 工具的统一宿主：
 * - InspireSeedsModal: 灵感生成器（无作品上下文，结果可入灵感库 / 创建作品）
 * - OutlineGenModal: 大纲生成器（必选作品，结果可导入到作品的章节）
 * - WorldBatchModal: 设定生成器（可选作品，结果可入世界规则 / 存为模板）
 * - CharacterBatchModal: 角色生成器（必选作品，结果可入角色库）
 *
 * 使用方式：在父组件保留 `useToolsHost()` 返回的 `open`/`host`，把 host 渲染进 DOM，
 * 各处入口（dashboard 卡 / Sidebar 等）调 `open(kind)` 触发。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apiChapters,
  apiCharacters,
  apiInspirations,
  apiTools,
  apiVolumes,
  apiWorks,
  apiWorldEntries,
  type ToolCharacterBatchOutput,
  type ToolInspireSeedsOutput,
  type ToolKind,
  type ToolOutlineGenOutput,
  type ToolRunResponse,
  type ToolWorldBatchOutput,
  type VolumeSummary,
  type WorkSummary,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { Select, type SelectOption } from "@/components/ui/select";
import { chapterLabel } from "@/lib/chapter-label";

// ============================================================================
// Hook：useToolsHost
// ============================================================================

export function useToolsHost(opts?: {
  defaultWorkId?: string;
  /** 任一工具把内容导入到作品（角色/规则/章节/灵感）成功后触发，宿主页据此刷新列表 */
  onImported?: () => void;
}) {
  const [activeKind, setActiveKind] = useState<ToolKind | null>(null);
  const [activeWorkId, setActiveWorkId] = useState<string | undefined>(
    opts?.defaultWorkId,
  );
  const onImported = opts?.onImported;

  const open = useCallback((kind: ToolKind, workId?: string) => {
    setActiveKind(kind);
    if (workId) setActiveWorkId(workId);
  }, []);

  const close = useCallback(() => setActiveKind(null), []);

  const host = (
    <>
      {activeKind === "inspire_seeds" && (
        <InspireSeedsModal onClose={close} onImported={onImported} />
      )}
      {activeKind === "outline_gen" && (
        <OutlineGenModal
          defaultWorkId={activeWorkId}
          onClose={close}
          onImported={onImported}
        />
      )}
      {activeKind === "world_batch" && (
        <WorldBatchModal
          defaultWorkId={activeWorkId}
          onClose={close}
          onImported={onImported}
        />
      )}
      {activeKind === "character_batch" && (
        <CharacterBatchModal
          defaultWorkId={activeWorkId}
          onClose={close}
          onImported={onImported}
        />
      )}
    </>
  );

  return { open, close, host };
}

// ============================================================================
// 公用：Modal 壳 + Spinner + 字段
// ============================================================================

function ModalShell({
  title,
  subtitle,
  onClose,
  children,
  width = "max-w-2xl",
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  width?: string;
}) {
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40">
      <div
        className={`bg-panel rounded-2xl shadow-2xl w-full ${width} max-h-[88vh] flex flex-col overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div>
            <h2 className="text-[15px] font-semibold text-text">{title}</h2>
            {subtitle && (
              <p className="text-[12px] text-text-mute mt-0.5">{subtitle}</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg grid place-items-center hover:bg-bg-soft text-text-mute"
          >
            ×
          </button>
        </header>
        <div className="flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

function Spinner({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-3 py-12">
      <div className="w-10 h-10 border-3 border-brand border-t-transparent rounded-full animate-spin" />
      <p className="text-[13px] text-text-mute">{message}</p>
      <p className="text-[11.5px] text-text-mute">
        请勿关闭本窗口，预计 10-30 秒
      </p>
    </div>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div className="m-5 p-4 rounded-lg bg-red-50 border border-red-200 text-[13px] text-red-700">
      <div className="font-semibold mb-1">生成失败</div>
      <div className="whitespace-pre-wrap break-all">{message}</div>
    </div>
  );
}

function FieldLabel({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <div className="flex items-baseline justify-between mb-1.5">
        <span className="text-[12.5px] font-medium text-text">{label}</span>
        {hint && <span className="text-[11px] text-text-mute">{hint}</span>}
      </div>
      {children}
    </label>
  );
}

const inputCls =
  "w-full px-3 py-2 rounded-lg border border-border bg-bg text-[13px] text-text focus:outline-none focus:border-brand focus:ring-1 focus:ring-brand";

// ============================================================================
// 1. 灵感生成器（无作品上下文）
// ============================================================================

function InspireSeedsModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported?: () => void;
}) {
  const [genre, setGenre] = useState("");
  const [tone, setTone] = useState("");
  const [keywords, setKeywords] = useState("");
  const [count, setCount] = useState(5);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] =
    useState<ToolRunResponse<ToolInspireSeedsOutput> | null>(null);

  async function run() {
    setRunning(true);
    setError(null);
    try {
      const res = await apiTools.inspireSeeds({
        genre: genre.trim() || undefined,
        tone: tone.trim() || undefined,
        keywords: keywords
          .split(/[,，、\s]+/)
          .map((k) => k.trim())
          .filter(Boolean),
        count,
      });
      setResult(res);
    } catch (e) {
      setError(formatApiError(e, { fallback: "生成失败，请重试" }));
    } finally {
      setRunning(false);
    }
  }

  return (
    <ModalShell
      title="灵感生成器"
      subtitle="AI 给你 5 条可立刻动笔的故事 logline，可保存到灵感库"
      onClose={onClose}
    >
      {!result && !running && (
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <FieldLabel label="题材">
              <input
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                placeholder="玄幻 / 都市 / 科幻 / 武侠 / 言情"
                className={inputCls}
              />
            </FieldLabel>
            <FieldLabel label="调性">
              <input
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                placeholder="热血 / 治愈 / 悬疑 / 黑暗"
                className={inputCls}
              />
            </FieldLabel>
          </div>
          <FieldLabel label="关键词" hint="多个用逗号或空格分隔">
            <input
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="剑、复仇、AI、末世……"
              className={inputCls}
            />
          </FieldLabel>
          <FieldLabel label={`生成条数（${count}）`}>
            <input
              type="range"
              min={3}
              max={8}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className="w-full accent-brand"
            />
          </FieldLabel>
          {error && <ErrorBox message={error} />}
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-[13px] hover:bg-bg-soft"
            >
              取消
            </button>
            <button
              onClick={run}
              className="px-4 py-2 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90"
            >
              开始生成
            </button>
          </div>
        </div>
      )}
      {running && <Spinner message="AI 正在为你头脑风暴 5 条 logline……" />}
      {result && (
        <InspireSeedsResult
          output={result.output}
          onClose={onClose}
          onImported={onImported}
          onAgain={() => {
            setResult(null);
            setError(null);
          }}
        />
      )}
    </ModalShell>
  );
}

function InspireSeedsResult({
  output,
  onClose,
  onAgain,
  onImported,
}: {
  output: ToolInspireSeedsOutput;
  onClose: () => void;
  onAgain: () => void;
  onImported?: () => void;
}) {
  const [savedIds, setSavedIds] = useState<Set<number>>(new Set());
  const [savingIdx, setSavingIdx] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<{ idx: number; msg: string } | null>(
    null,
  );

  async function saveOne(idx: number) {
    const it = output.items[idx];
    setSavingIdx(idx);
    setSaveError(null);
    try {
      await apiInspirations.create({
        kind: "custom",
        title: it.logline.slice(0, 30),
        content: `【${it.logline}】\n\n主角：${it.hero}\n\n冲突：${it.conflict}\n\n标签：${it.tags.join(" / ")}`,
        tags: it.tags,
        source: "ai",
      });
      setSavedIds(new Set([...savedIds, idx]));
      onImported?.();
    } catch (e) {
      setSaveError({
        idx,
        msg: formatApiError(e, { fallback: "收藏失败，请重试" }),
      });
    } finally {
      setSavingIdx(null);
    }
  }

  return (
    <div className="p-5 space-y-3">
      {output.items.map((it, i) => (
        <div
          key={i}
          className="p-4 rounded-xl border border-border bg-bg-soft hover:border-brand/40 transition"
        >
          <div className="text-[14px] font-semibold text-text mb-2">
            {it.logline}
          </div>
          <div className="text-[12.5px] text-text-mute space-y-1">
            <div>
              <span className="text-text font-medium">主角</span> · {it.hero}
            </div>
            <div>
              <span className="text-text font-medium">冲突</span> ·{" "}
              {it.conflict}
            </div>
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {it.tags.map((t) => (
                <span
                  key={t}
                  className="px-2 py-0.5 rounded-md bg-panel text-[11px] text-text-mute border border-border"
                >
                  {t}
                </span>
              ))}
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button
              onClick={() => saveOne(i)}
              disabled={savedIds.has(i) || savingIdx === i}
              className="px-3 py-1.5 rounded-md text-[12px] bg-brand text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {savedIds.has(i)
                ? "已收藏 ✓"
                : savingIdx === i
                  ? "收藏中…"
                  : "收藏到灵感库"}
            </button>
            <button
              onClick={() => copyText(formatLogline(it))}
              className="px-3 py-1.5 rounded-md text-[12px] hover:bg-panel"
            >
              复制
            </button>
          </div>
          {saveError?.idx === i && (
            <div className="mt-2 text-[12px] text-red-700">{saveError.msg}</div>
          )}
        </div>
      ))}
      <div className="flex justify-between pt-2">
        <button
          onClick={onAgain}
          className="px-4 py-2 rounded-lg text-[13px] hover:bg-bg-soft"
        >
          ↻ 再来一组
        </button>
        <button
          onClick={onClose}
          className="px-4 py-2 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90"
        >
          完成
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// 2. 大纲生成器（必须选作品）
// ============================================================================

function OutlineGenModal({
  defaultWorkId,
  onClose,
  onImported,
}: {
  defaultWorkId?: string;
  onClose: () => void;
  onImported?: () => void;
}) {
  const [works, setWorks] = useState<WorkSummary[]>([]);
  const [workId, setWorkId] = useState<string>(defaultWorkId ?? "");
  const [volumeCount, setVolumeCount] = useState(1);
  const [chaptersPerVolume, setChaptersPerVolume] = useState(10);
  const [hint, setHint] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] =
    useState<ToolRunResponse<ToolOutlineGenOutput> | null>(null);

  useEffect(() => {
    apiWorks
      .list({ limit: 50 })
      .then((res) => {
        setWorks(res.items);
        if (!workId && res.items.length > 0) setWorkId(res.items[0].id);
      })
      .catch(() => {});
  }, []); // eslint-disable-line

  async function run() {
    if (!workId) {
      setError("请先选择目标作品");
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await apiTools.outlineGen({
        workId,
        volumeCount,
        chaptersPerVolume,
        hint: hint.trim() || undefined,
      });
      setResult(res);
    } catch (e) {
      setError(formatApiError(e, { fallback: "生成失败，请重试" }));
    } finally {
      setRunning(false);
    }
  }

  return (
    <ModalShell
      title="大纲生成器"
      subtitle="基于作品的故事内核（5 字段）展开 N 卷 M 章大纲，可一键导入"
      onClose={onClose}
    >
      {!result && !running && (
        <div className="p-5 space-y-4">
          <FieldLabel label="目标作品">
            <Select
              value={workId}
              onChange={setWorkId}
              options={
                works.length === 0
                  ? ([{ value: "", label: "（暂无作品）" }] as SelectOption[])
                  : works.map((w) => ({ value: w.id, label: w.title }))
              }
              placeholder="选择作品"
              className="w-full"
            />
          </FieldLabel>
          <div className="grid grid-cols-2 gap-3">
            <FieldLabel label={`卷数（${volumeCount}）`}>
              <input
                type="range"
                min={1}
                max={3}
                value={volumeCount}
                onChange={(e) => setVolumeCount(Number(e.target.value))}
                className="w-full accent-brand"
              />
            </FieldLabel>
            <FieldLabel label={`每卷章节数（${chaptersPerVolume}）`}>
              <input
                type="range"
                min={3}
                max={30}
                value={chaptersPerVolume}
                onChange={(e) =>
                  setChaptersPerVolume(Number(e.target.value))
                }
                className="w-full accent-brand"
              />
            </FieldLabel>
          </div>
          <FieldLabel
            label="附加指引（可选）"
            hint="例如『走双线叙事』『第二卷转入山门』"
          >
            <textarea
              value={hint}
              onChange={(e) => setHint(e.target.value)}
              rows={3}
              className={inputCls}
            />
          </FieldLabel>
          {error && <ErrorBox message={error} />}
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-[13px] hover:bg-bg-soft"
            >
              取消
            </button>
            <button
              onClick={run}
              disabled={!workId}
              className="px-4 py-2 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
            >
              开始生成（共 {volumeCount * chaptersPerVolume} 章）
            </button>
          </div>
        </div>
      )}
      {running && (
        <Spinner
          message={`AI 正在生成 ${volumeCount} 卷 × ${chaptersPerVolume} 章大纲……`}
        />
      )}
      {result && (
        <OutlineGenResult
          workId={workId}
          output={result.output}
          onClose={onClose}
          onImported={onImported}
        />
      )}
    </ModalShell>
  );
}

function OutlineGenResult({
  workId,
  output,
  onClose,
  onImported,
}: {
  workId: string;
  output: ToolOutlineGenOutput;
  onClose: () => void;
  onImported?: () => void;
}) {
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<{
    volumes: number;
    chapters: number;
  } | null>(null);
  // 串行导入几十章可能要十几秒，实时显示进度，别让用户以为卡死
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // 中断后的续传断点：记住"下一个要建的卷/章"，重试时不重复创建已落库的部分
  const resumeRef = useRef({ volIdx: 0, chIdx: 0, done: 0 });
  // 卷序号 → 已创建的 volumeId，续传时直接复用，避免建出重复的空卷
  const volumeIdsRef = useRef<Record<number, string>>({});
  const totalChapters = output.volumes.reduce(
    (s, v) => s + v.chapters.length,
    0,
  );
  // 作品已有的卷（按 order）。生成结果的卷序号 number 对应这里的第 number 卷：
  // 续写卷一剩下的章就并进卷一，不再在卷三后面另起一个「卷四」
  const [existingVols, setExistingVols] = useState<VolumeSummary[] | null>(null);
  useEffect(() => {
    let alive = true;
    apiVolumes
      .listByWork(workId)
      .then((vs) => alive && setExistingVols([...vs].sort((a, b) => a.order - b.order)))
      .catch(() => alive && setExistingVols([]));
    return () => {
      alive = false;
    };
  }, [workId]);
  const targetOf = (num: number) => existingVols?.[num - 1] ?? null;
  const mergeCount = output.volumes.filter((v) => targetOf(v.number)).length;

  async function runImport() {
    setImporting(true);
    setError(null);
    const { done: startedFrom } = resumeRef.current;
    let { volIdx, chIdx } = resumeRef.current;
    let done = startedFrom;
    try {
      for (; volIdx < output.volumes.length; volIdx++, chIdx = 0) {
        const vol = output.volumes[volIdx];
        let volumeId = volumeIdsRef.current[volIdx] ?? targetOf(vol.number)?.id;
        if (volumeId) volumeIdsRef.current[volIdx] = volumeId;
        if (!volumeId) {
          const created = await apiVolumes.create(workId, {
            title: vol.title.slice(0, 80),
            description: vol.positioning?.trim()
              ? vol.positioning.trim().slice(0, 2000)
              : null,
            targetChapters: vol.chapters.length,
          });
          volumeId = created.id;
          volumeIdsRef.current[volIdx] = volumeId;
        }
        // 串行建章：后端虽有 Work 行锁保证并发安全，但串行才能保证 order 与预览一致
        for (; chIdx < vol.chapters.length; chIdx++) {
          const ch = vol.chapters[chIdx];
          await apiChapters.create(workId, {
            volumeId,
            title: ch.title,
            goal: buildChapterGoal(ch),
          });
          done++;
          setProgress(done);
        }
      }
      resumeRef.current = { volIdx, chIdx: 0, done };
      setImported({
        volumes: Object.keys(volumeIdsRef.current).length,
        chapters: done,
      });
      onImported?.();
    } catch (e) {
      resumeRef.current = { volIdx, chIdx, done };
      setError(formatApiError(e, { fallback: "导入失败" }));
      if (done > startedFrom) onImported?.(); // 部分成功也要让宿主刷新
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="p-5 space-y-4">
      {output.volumes.map((vol) => (
        <div
          key={vol.number}
          className="rounded-xl border border-border overflow-hidden"
        >
          <div className="px-4 py-3 bg-bg-soft border-b border-border">
            <div className="text-[14px] font-semibold text-text">
              {vol.title}
            </div>
            <div className="text-[12px] text-text-mute mt-0.5">
              {vol.positioning}
            </div>
          </div>
          <div className="divide-y divide-border">
            {vol.chapters.map((ch) => (
              <div key={ch.number} className="px-4 py-3">
                <div className="flex items-baseline justify-between">
                  <div className="text-[13px] font-medium text-text">
                    {chapterLabel(ch.number, ch.title)}
                  </div>
                  <div className="text-[11px] text-text-mute shrink-0 ml-3">
                    冲突：{ch.conflict}
                  </div>
                </div>
                <div className="text-[12px] text-text-mute mt-1.5 leading-relaxed">
                  {ch.logline}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {error && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[13px] text-red-700">
          <div className="font-semibold mb-1">导入中断</div>
          <div className="whitespace-pre-wrap break-all">{error}</div>
          <div className="mt-1.5 text-[12px]">
            {progress > 0
              ? `已成功导入 ${progress} 章并保留在作品里，点「继续导入」从第 ${progress + 1} 章接着建，不会重复创建。`
              : "还没有章节写入作品，可以直接重试。"}
          </div>
        </div>
      )}
      {imported && (
        <div className="p-3 rounded-lg bg-green-50 border border-green-200 text-[13px] text-green-700">
          已导入 {imported.chapters} 章
          {output.volumes.length > mergeCount
            ? `，新建 ${output.volumes.length - mergeCount} 卷`
            : ""}
          <a
            href={`/outline?work=${workId}`}
            className="ml-2 underline hover:opacity-80"
          >
            查看大纲 →
          </a>
        </div>
      )}
      {!imported && (
        <p className="text-[11.5px] text-text-mute leading-relaxed">
          {mergeCount > 0
            ? `${totalChapters} 章会接在已有的${output.volumes
                .filter((v) => targetOf(v.number))
                .map((v) => `「${targetOf(v.number)!.title}」`)
                .join("")}末尾${
                output.volumes.length > mergeCount
                  ? `，另新建 ${output.volumes.length - mergeCount} 个卷`
                  : ""
              }；`
            : `导入会在作品末尾新建 ${output.volumes.length} 个卷并把 ${totalChapters} 章按卷归位；`}
          每章的 logline 与冲突写入「本章目标」，不会占用章节摘要。
        </p>
      )}
      <div className="flex justify-end gap-2 pt-2">
        <button
          onClick={onClose}
          className="px-4 py-2 rounded-lg text-[13px] hover:bg-bg-soft"
        >
          {imported ? "完成" : "取消"}
        </button>
        {!imported && (
          <button
            onClick={runImport}
            disabled={importing}
            className="px-4 py-2 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
          >
            {importing
              ? `导入中… ${progress}/${totalChapters}`
              : error
                ? progress > 0
                  ? `继续导入（剩余 ${totalChapters - progress} 章）`
                  : "重试导入"
                : output.volumes.length > mergeCount
                  ? `导入 ${totalChapters} 章（新建 ${output.volumes.length - mergeCount} 卷）`
                  : `导入 ${totalChapters} 章`}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * 章节意图写 `goal` 而不是 `summary`：
 * `PATCH /chapters/:id/summary` 的语义是"用户手改摘要"，会置 summaryEditedAt
 * 把这一章锁成 manual —— AI 从此不再覆盖，且这段 stub 会被当作前情摘要
 * 喂进后续续写的上下文，直接拉低生成质量。
 */
function buildChapterGoal(ch: { logline: string; conflict: string }): string {
  return [ch.logline?.trim(), ch.conflict?.trim() && `冲突：${ch.conflict.trim()}`]
    .filter(Boolean)
    .join("\n")
    .slice(0, 500);
}

// ============================================================================
// 3. 设定生成器（可选作品；未选则只能存模板）
// ============================================================================

function WorldBatchModal({
  defaultWorkId,
  onClose,
  onImported,
}: {
  defaultWorkId?: string;
  onClose: () => void;
  onImported?: () => void;
}) {
  const [works, setWorks] = useState<WorkSummary[]>([]);
  const [workId, setWorkId] = useState<string>(defaultWorkId ?? "");
  const [genre, setGenre] = useState("");
  const [theme, setTheme] = useState("");
  const [count, setCount] = useState(8);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] =
    useState<ToolRunResponse<ToolWorldBatchOutput> | null>(null);

  useEffect(() => {
    apiWorks
      .list({ limit: 50 })
      .then((res) => {
        setWorks(res.items);
        if (!workId && res.items.length > 0) setWorkId(res.items[0].id);
      })
      .catch(() => {});
  }, []); // eslint-disable-line

  async function run() {
    setRunning(true);
    setError(null);
    try {
      const res = await apiTools.worldBatch({
        workId: workId || undefined,
        genre: genre.trim() || undefined,
        theme: theme.trim() || undefined,
        count,
      });
      setResult(res);
    } catch (e) {
      setError(formatApiError(e, { fallback: "生成失败，请重试" }));
    } finally {
      setRunning(false);
    }
  }

  return (
    <ModalShell
      title="设定生成器"
      subtitle="批量生成 4-12 条世界规则（力量体系 / 种族 / 地理 / 律法 / 历史）"
      onClose={onClose}
    >
      {!result && !running && (
        <div className="p-5 space-y-4">
          <FieldLabel label="目标作品（可不选，未选则结果不会落库）">
            <Select
              value={workId}
              onChange={setWorkId}
              options={[
                { value: "", label: "（不绑定作品）" },
                ...works.map((w) => ({ value: w.id, label: w.title })),
              ]}
              className="w-full"
            />
          </FieldLabel>
          <div className="grid grid-cols-2 gap-3">
            <FieldLabel label="题材">
              <input
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                placeholder="东方玄幻 / 蒸汽朋克"
                className={inputCls}
              />
            </FieldLabel>
            <FieldLabel label="主题">
              <input
                value={theme}
                onChange={(e) => setTheme(e.target.value)}
                placeholder="修真九品 / 灵气稀薄"
                className={inputCls}
              />
            </FieldLabel>
          </div>
          <FieldLabel label={`生成条数（${count}）`}>
            <input
              type="range"
              min={4}
              max={12}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className="w-full accent-brand"
            />
          </FieldLabel>
          {error && <ErrorBox message={error} />}
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-[13px] hover:bg-bg-soft"
            >
              取消
            </button>
            <button
              onClick={run}
              className="px-4 py-2 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90"
            >
              开始生成
            </button>
          </div>
        </div>
      )}
      {running && <Spinner message={`AI 正在搭建 ${count} 条世界规则……`} />}
      {result && (
        <WorldBatchResult
          workId={workId}
          output={result.output}
          onClose={onClose}
          onImported={onImported}
        />
      )}
    </ModalShell>
  );
}

function WorldBatchResult({
  workId,
  output,
  onClose,
  onImported,
}: {
  workId: string;
  output: ToolWorldBatchOutput;
  onClose: () => void;
  onImported?: () => void;
}) {
  const [selected, setSelected] = useState<Set<number>>(
    new Set(output.rules.map((_, i) => i)),
  );
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(i: number) {
    const s = new Set(selected);
    if (s.has(i)) s.delete(i);
    else s.add(i);
    setSelected(s);
  }

  async function importSelected() {
    if (!workId) {
      setError("请在表单页选择作品后再导入");
      return;
    }
    setImporting(true);
    setError(null);
    try {
      for (const i of selected) {
        const r = output.rules[i];
        await apiWorldEntries.create(workId, {
          title: r.title,
          category: r.category as
            | "power"
            | "race"
            | "geo"
            | "rule"
            | "history",
          summary: r.summary,
          desc: r.desc,
        });
      }
      setImported(true);
      onImported?.();
    } catch (e) {
      setError(formatApiError(e, { fallback: "导入失败，请重试" }));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="p-5 space-y-3">
      {output.skippedDuplicates && output.skippedDuplicates.length > 0 && (
        <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
          已跳过 {output.skippedDuplicates.length} 个与书中已有设定同名的结果：
          {output.skippedDuplicates.join("、")}
        </div>
      )}
      {output.rules.map((r, i) => (
        <label
          key={i}
          className="flex gap-3 p-4 rounded-xl border border-border bg-bg-soft cursor-pointer hover:border-brand/40"
        >
          <input
            type="checkbox"
            checked={selected.has(i)}
            onChange={() => toggle(i)}
            className="mt-1 accent-brand"
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline gap-2 mb-1">
              <span className="text-[14px] font-semibold text-text">
                {r.title}
              </span>
              <span className="px-1.5 py-0.5 rounded-md bg-panel text-[10.5px] text-text-mute border border-border">
                {r.category}
              </span>
            </div>
            <div className="text-[12.5px] text-text mb-1.5 italic">
              {r.summary}
            </div>
            <div className="text-[12px] text-text-mute leading-relaxed">
              {r.desc}
            </div>
          </div>
        </label>
      ))}
      {error && <ErrorBox message={error} />}
      {imported && (
        <div className="p-3 rounded-lg bg-green-50 border border-green-200 text-[13px] text-green-700">
          已导入 {selected.size} 条规则
          <a
            href={`/world?work=${workId}`}
            className="ml-2 underline hover:opacity-80"
          >
            前往查看 →
          </a>
        </div>
      )}
      <div className="flex justify-between pt-2">
        <span className="text-[12px] text-text-mute self-center">
          已选 {selected.size} / {output.rules.length}
        </span>
        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-[13px] hover:bg-bg-soft"
          >
            {imported ? "完成" : "取消"}
          </button>
          {!imported && (
            <button
              onClick={importSelected}
              disabled={importing || selected.size === 0 || !workId}
              className="px-4 py-2 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
              title={!workId ? "需要先在表单选作品" : ""}
            >
              {importing ? "导入中…" : `导入 ${selected.size} 条到作品`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 4. 角色生成器（可选作品；未选不能导入）
// ============================================================================

function CharacterBatchModal({
  defaultWorkId,
  onClose,
  onImported,
}: {
  defaultWorkId?: string;
  onClose: () => void;
  onImported?: () => void;
}) {
  const [works, setWorks] = useState<WorkSummary[]>([]);
  const [workId, setWorkId] = useState<string>(defaultWorkId ?? "");
  const [genre, setGenre] = useState("");
  const [hint, setHint] = useState("");
  // 存字符串：受控 number input 若在 onChange 里 `Number("") || 0` 会把清空立即
  // 打回 "0"，用户永远删不掉 0（实测 bug）。空串合法，提交时再转数字。
  const [composition, setComposition] = useState<Record<string, string>>({
    hero: "1",
    heroine: "0",
    villain: "1",
    ally: "2",
    mystery: "0",
    other: "2",
  });
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] =
    useState<ToolRunResponse<ToolCharacterBatchOutput> | null>(null);

  useEffect(() => {
    apiWorks
      .list({ limit: 50 })
      .then((res) => {
        setWorks(res.items);
        if (!workId && res.items.length > 0) setWorkId(res.items[0].id);
      })
      .catch(() => {});
  }, []); // eslint-disable-line

  const MAX_TOTAL = 20;
  const total = useMemo(
    () =>
      Object.values(composition).reduce(
        (a, b) => a + (parseInt(b, 10) || 0),
        0,
      ),
    [composition],
  );

  async function run() {
    if (total === 0) {
      setError("请至少分配一个角色");
      return;
    }
    if (total > MAX_TOTAL) {
      setError(`一次最多生成 ${MAX_TOTAL} 个角色（当前 ${total} 个）`);
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const comp = (
        ["hero", "heroine", "villain", "ally", "mystery", "other"] as const
      )
        .map((k) => ({ roleType: k, count: parseInt(composition[k], 10) || 0 }))
        .filter((c) => c.count > 0);
      const res = await apiTools.characterBatch({
        workId: workId || undefined,
        genre: genre.trim() || undefined,
        hint: hint.trim() || undefined,
        composition: comp,
      });
      setResult(res);
    } catch (e) {
      setError(formatApiError(e, { fallback: "生成失败，请重试" }));
    } finally {
      setRunning(false);
    }
  }

  return (
    <ModalShell
      title="角色生成器"
      subtitle="按角色坐标批量生成 N 个角色卡，可选择性导入到作品"
      onClose={onClose}
    >
      {!result && !running && (
        <div className="p-5 space-y-4">
          <FieldLabel label="目标作品（可不选）">
            <Select
              value={workId}
              onChange={setWorkId}
              options={[
                { value: "", label: "（不绑定作品）" },
                ...works.map((w) => ({ value: w.id, label: w.title })),
              ]}
              className="w-full"
            />
          </FieldLabel>
          <div className="grid grid-cols-2 gap-3">
            <FieldLabel label="题材">
              <input
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                placeholder="古风 / 都市"
                className={inputCls}
              />
            </FieldLabel>
            <FieldLabel label="附加提示">
              <input
                value={hint}
                onChange={(e) => setHint(e.target.value)}
                placeholder="民国背景，主角带异能"
                className={inputCls}
              />
            </FieldLabel>
          </div>
          <FieldLabel label={`角色坐标（共 ${total} 个）`}>
            <div className="grid grid-cols-6 gap-2">
              {(
                [
                  ["hero", "主角"],
                  ["heroine", "女主"],
                  ["villain", "反派"],
                  ["ally", "盟友"],
                  ["mystery", "谜团"],
                  ["other", "其他"],
                ] as const
              ).map(([k, label]) => (
                <div key={k} className="text-center">
                  <div className="text-[11.5px] text-text-mute mb-1">
                    {label}
                  </div>
                  <input
                    type="number"
                    min={0}
                    max={6}
                    value={composition[k]}
                    onChange={(e) => {
                      // 保留原始输入（含空串），只挡非法字符与超界
                      const raw = e.target.value;
                      if (raw === "") {
                        setComposition({ ...composition, [k]: "" });
                        return;
                      }
                      const n = parseInt(raw, 10);
                      if (Number.isNaN(n)) return;
                      setComposition({
                        ...composition,
                        [k]: String(Math.max(0, Math.min(6, n))),
                      });
                    }}
                    onBlur={() => {
                      // 失焦时空串归一为 0，视觉整洁
                      if (composition[k] === "") {
                        setComposition({ ...composition, [k]: "0" });
                      }
                    }}
                    className={`${inputCls} text-center`}
                  />
                </div>
              ))}
            </div>
          </FieldLabel>
          {error && <ErrorBox message={error} />}
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-[13px] hover:bg-bg-soft"
            >
              取消
            </button>
            <button
              onClick={run}
              disabled={total === 0 || total > MAX_TOTAL}
              title={total > MAX_TOTAL ? `一次最多 ${MAX_TOTAL} 个` : undefined}
              className="px-4 py-2 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
            >
              开始生成（{total} 个角色{total > MAX_TOTAL ? " · 超上限" : ""}）
            </button>
          </div>
        </div>
      )}
      {running && <Spinner message={`AI 正在打磨 ${total} 张角色卡……`} />}
      {result && (
        <CharacterBatchResult
          workId={workId}
          output={result.output}
          onClose={onClose}
          onImported={onImported}
        />
      )}
    </ModalShell>
  );
}

function CharacterBatchResult({
  workId,
  output,
  onClose,
  onImported,
}: {
  workId: string;
  output: ToolCharacterBatchOutput;
  onClose: () => void;
  onImported?: () => void;
}) {
  const [selected, setSelected] = useState<Set<number>>(
    new Set(output.characters.map((_, i) => i)),
  );
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(i: number) {
    const s = new Set(selected);
    if (s.has(i)) s.delete(i);
    else s.add(i);
    setSelected(s);
  }

  async function importSelected() {
    if (!workId) {
      setError("请在表单页选择目标作品后再导入");
      return;
    }
    setImporting(true);
    setError(null);
    try {
      for (const i of selected) {
        const c = output.characters[i];
        await apiCharacters.create(workId, {
          name: c.name,
          roleType: c.roleType as
            | "hero"
            | "heroine"
            | "ally"
            | "villain"
            | "mystery"
            | "other",
          // tags 不能当 aliases：别名是正文里认人用的，「力大无穷」「落魄公子」成了别名，
          // 出场统计就全乱了。外观和标签都拼进简介
          intro: [
            c.intro,
            c.appearance ? `外观：${c.appearance}` : null,
            c.tags?.length ? `标签：${c.tags.join(" / ")}` : null,
          ]
            .filter(Boolean)
            .join("\n"),
          desire: c.motivation,
        });
      }
      setImported(true);
      onImported?.();
    } catch (e) {
      setError(formatApiError(e, { fallback: "导入失败，请重试" }));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="p-5 space-y-3">
      {output.skippedDuplicates && output.skippedDuplicates.length > 0 && (
        <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
          已跳过 {output.skippedDuplicates.length} 个与书中已有角色同名的结果：
          {output.skippedDuplicates.join("、")}
        </div>
      )}
      {output.characters.map((c, i) => (
        <label
          key={i}
          className="flex gap-3 p-4 rounded-xl border border-border bg-bg-soft cursor-pointer hover:border-brand/40"
        >
          <input
            type="checkbox"
            checked={selected.has(i)}
            onChange={() => toggle(i)}
            className="mt-1 accent-brand"
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline gap-2 mb-1">
              <span className="text-[14px] font-semibold text-text">
                {c.name}
              </span>
              <span className="px-1.5 py-0.5 rounded-md bg-panel text-[10.5px] text-text-mute border border-border">
                {ROLE_LABEL[c.roleType] ?? c.roleType}
              </span>
            </div>
            <div className="text-[12.5px] text-text-mute space-y-0.5">
              <div>{c.intro}</div>
              <div className="italic">动机：{c.motivation}</div>
              <div>外观：{c.appearance}</div>
              <div className="flex flex-wrap gap-1 mt-1.5">
                {c.tags.map((t) => (
                  <span
                    key={t}
                    className="px-1.5 py-0.5 rounded bg-panel text-[10.5px] text-text-mute border border-border"
                  >
                    {t}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </label>
      ))}
      {error && <ErrorBox message={error} />}
      {imported && (
        <div className="p-3 rounded-lg bg-green-50 border border-green-200 text-[13px] text-green-700">
          已导入 {selected.size} 个角色到作品
          <a
            href={`/characters?work=${workId}`}
            className="ml-2 underline hover:opacity-80"
          >
            前往查看 →
          </a>
        </div>
      )}
      <div className="flex justify-between pt-2">
        <span className="text-[12px] text-text-mute self-center">
          已选 {selected.size} / {output.characters.length}
        </span>
        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-[13px] hover:bg-bg-soft"
          >
            {imported ? "完成" : "取消"}
          </button>
          {!imported && (
            <button
              onClick={importSelected}
              disabled={importing || selected.size === 0 || !workId}
              className="px-4 py-2 rounded-lg bg-brand text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
            >
              {importing ? "导入中…" : `导入 ${selected.size} 个到作品`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
const ROLE_LABEL: Record<string, string> = {
  hero: "主角",
  heroine: "女主",
  ally: "盟友",
  villain: "反派",
  mystery: "谜团",
  other: "其他",
};

function formatLogline(it: { logline: string; hero: string; conflict: string }) {
  return `【${it.logline}】\n主角：${it.hero}\n冲突：${it.conflict}`;
}

function copyText(s: string) {
  navigator.clipboard?.writeText(s).catch(() => {});
}
