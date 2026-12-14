"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { IconTrash } from "@/components/icons";
import { WorkCover } from "@/components/WorkCover";
import { apiChapters, apiTrash, apiWorks, type TrashedChapter } from "@/lib/api";
import type { TrashedWorkDTO } from "@ai-novel/shared";
import { absoluteTime, formatWords, relativeTime } from "@/lib/format";
import { formatApiError } from "@/lib/format-error";
import { refreshTodayStats } from "@/lib/hooks/useTodayStats";

interface RestoredHint {
  text: string;
  href: string;
}

export default function TrashPage() {
  const [works, setWorks] = useState<TrashedWorkDTO[] | null>(null);
  const [chapters, setChapters] = useState<TrashedChapter[] | null>(null);
  // 两个列表各管各的错误：一个接口挂了不该把另一个也说成"空"
  const [worksError, setWorksError] = useState<string | null>(null);
  const [chaptersError, setChaptersError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingPurge, setPendingPurge] = useState<PurgeTarget | null>(null);
  const [restored, setRestored] = useState<RestoredHint | null>(null);
  const restoredTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reloadWorks = useCallback(async () => {
    try {
      setWorks(await apiTrash.listWorks());
      setWorksError(null);
    } catch (e) {
      setWorksError(formatApiError(e, { fallback: "已删除作品加载失败" }));
    }
  }, []);

  const reloadChapters = useCallback(async () => {
    try {
      setChapters(await apiTrash.listChapters());
      setChaptersError(null);
    } catch (e) {
      setChaptersError(formatApiError(e, { fallback: "已删除章节加载失败" }));
    }
  }, []);

  useEffect(() => {
    void reloadWorks();
    void reloadChapters();
  }, [reloadWorks, reloadChapters]);

  useEffect(
    () => () => {
      if (restoredTimer.current) clearTimeout(restoredTimer.current);
    },
    [],
  );

  const showRestored = useCallback((hint: RestoredHint) => {
    setRestored(hint);
    if (restoredTimer.current) clearTimeout(restoredTimer.current);
    restoredTimer.current = setTimeout(() => setRestored(null), 8000);
  }, []);

  const handleRestoreWork = useCallback(
    async (w: TrashedWorkDTO) => {
      setBusyId(w.id);
      try {
        await apiWorks.restore(w.id);
        setWorks((rows) => rows?.filter((r) => r.id !== w.id) ?? null);
        showRestored({
          text: `《${w.title}》已恢复，${w.chapterCount} 章内容原样回来了`,
          href: `/write?work=${w.id}`,
        });
        // 该作品自己的已删章节此前被排除在章节回收站之外，恢复后要重新出现
        void reloadChapters();
        // 工作台的作品数/最近更新走同一份缓存，恢复后立刻对账，别等 30s 轮询
        void refreshTodayStats();
      } catch (e) {
        setWorksError(formatApiError(e, { fallback: "恢复失败，请重试" }));
      } finally {
        setBusyId(null);
      }
    },
    [reloadChapters, showRestored],
  );

  const handleRestoreChapter = useCallback(
    async (it: TrashedChapter) => {
      setBusyId(it.id);
      try {
        await apiChapters.restore(it.id);
        setChapters((rows) => rows?.filter((r) => r.id !== it.id) ?? null);
        // 恢复完不说恢复到哪去了，用户只能自己去翻章节列表
        showRestored({
          text: `「${it.title || "(无标题)"}」已恢复到《${it.workTitle}》的章节列表`,
          href: `/write?work=${it.workId}&chapter=${it.id}`,
        });
      } catch (e) {
        setChaptersError(formatApiError(e, { fallback: "恢复失败，请重试" }));
      } finally {
        setBusyId(null);
      }
    },
    [showRestored],
  );

  const handlePurge = useCallback(async (t: PurgeTarget) => {
    setBusyId(t.id);
    try {
      if (t.kind === "work") {
        await apiWorks.hardRemove(t.id);
        setWorks((rows) => rows?.filter((r) => r.id !== t.id) ?? null);
      } else {
        await apiChapters.hardRemove(t.id);
        setChapters((rows) => rows?.filter((r) => r.id !== t.id) ?? null);
      }
      setPendingPurge(null);
    } catch (e) {
      const msg = formatApiError(e, { fallback: "永久删除失败" });
      if (t.kind === "work") setWorksError(msg);
      else setChaptersError(msg);
      setPendingPurge(null);
    } finally {
      setBusyId(null);
    }
  }, []);

  return (
    <div className="flex flex-col gap-4 min-h-0">
      <header className="flex items-center gap-3">
        <div className="w-10 h-10 grid place-items-center rounded-lg bg-bg text-text-soft">
          <IconTrash width={20} height={20} />
        </div>
        <div className="flex-1">
          <h1 className="text-[18px] font-semibold text-text">回收站</h1>
          <p className="text-[12.5px] text-text-mute">
            已删除的作品和章节都在这里，可以恢复。
          </p>
        </div>
      </header>

      {restored && (
        <div className="px-4 py-3 rounded-lg bg-emerald-50 text-[12.5px] text-emerald-800 flex items-center gap-3">
          <span className="flex-1">{restored.text}</span>
          <Link
            href={restored.href}
            className="px-2.5 h-7 inline-flex items-center rounded-md bg-panel text-[11.5px] text-text-soft hover:text-text"
          >
            去查看
          </Link>
        </div>
      )}

      <Section
        title="已删除作品"
        count={works?.length}
        hint="恢复后章节、角色、设定原样回来；永久删除则连同全部内容一起移除。"
        error={worksError}
        onRetry={() => void reloadWorks()}
        loading={works === null && !worksError}
        empty={works?.length === 0}
        emptyText="没有已删除的作品。"
      >
        {works?.map((w) => (
          <li
            key={w.id}
            className="px-5 py-3 flex items-center gap-3 text-[13px]"
          >
            <WorkCover color={w.coverColor} icon={w.coverIcon} size="sm" />
            <div className="flex-1 min-w-0">
              <div className="text-text font-medium truncate">{w.title}</div>
              <div className="text-[11.5px] text-text-mute mt-0.5">
                {w.chapterCount} 章 · {formatWords(w.words)} 字 · 删除于{" "}
                <span title={absoluteTime(w.deletedAt)}>
                  {relativeTime(w.deletedAt)}
                </span>
              </div>
            </div>
            <button
              onClick={() => void handleRestoreWork(w)}
              disabled={busyId === w.id}
              className="px-3 h-8 rounded-md bg-bg hover:bg-border text-[12px] text-text-soft disabled:opacity-60"
            >
              {busyId === w.id ? "恢复中…" : "恢复作品"}
            </button>
            <button
              onClick={() =>
                setPendingPurge({
                  kind: "work",
                  id: w.id,
                  title: w.title,
                  detail: `${w.chapterCount} 章 · ${formatWords(w.words)} 字`,
                })
              }
              disabled={busyId === w.id}
              className="px-3 h-8 rounded-md text-[12px] text-danger hover:bg-danger/10 disabled:opacity-60"
            >
              永久删除
            </button>
          </li>
        ))}
      </Section>

      <Section
        title="已删除章节"
        count={chapters?.length}
        hint="不含已删除作品下的章节——那些会跟着作品一起恢复。"
        error={chaptersError}
        onRetry={() => void reloadChapters()}
        loading={chapters === null && !chaptersError}
        empty={chapters?.length === 0}
        emptyText="没有已删除的章节。"
      >
        {chapters?.map((it) => (
          <li
            key={it.id}
            className="px-5 py-3 flex items-center gap-3 text-[13px]"
          >
            <div className="flex-1 min-w-0">
              <div className="text-text font-medium truncate">
                {it.title || "(无标题)"}
              </div>
              <div className="text-[11.5px] text-text-mute mt-0.5">
                《{it.workTitle}》 · 第 {it.number} 章 ·{" "}
                {it.wordCount.toLocaleString()} 字 · 删除于{" "}
                <span title={absoluteTime(it.deletedAt)}>
                  {relativeTime(it.deletedAt)}
                </span>
              </div>
            </div>
            <button
              onClick={() => void handleRestoreChapter(it)}
              disabled={busyId === it.id}
              className="px-3 h-8 rounded-md bg-bg hover:bg-border text-[12px] text-text-soft disabled:opacity-60"
            >
              {busyId === it.id ? "恢复中…" : "恢复"}
            </button>
            <button
              onClick={() =>
                setPendingPurge({ kind: "chapter", id: it.id, title: it.title || "(无标题)" })
              }
              disabled={busyId === it.id}
              className="px-3 h-8 rounded-md text-[12px] text-danger hover:bg-danger/10 disabled:opacity-60"
            >
              永久删除
            </button>
          </li>
        ))}
      </Section>

      {pendingPurge && (
        <PurgeDialog
          item={pendingPurge}
          busy={busyId === pendingPurge.id}
          onCancel={() => setPendingPurge(null)}
          onConfirm={() => void handlePurge(pendingPurge)}
        />
      )}
    </div>
  );
}

function Section({
  title,
  count,
  hint,
  error,
  onRetry,
  loading,
  empty,
  emptyText,
  children,
}: {
  title: string;
  count?: number;
  hint: string;
  error: string | null;
  onRetry: () => void;
  loading: boolean;
  empty?: boolean;
  emptyText: string;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-panel rounded-xl shadow-sm overflow-hidden">
      <div className="px-5 py-3 border-b border-border-soft flex items-center gap-2">
        <span className="text-[12.5px] text-text-soft font-medium">
          {title}
          {typeof count === "number" && ` · ${count}`}
        </span>
        <span className="text-[11.5px] text-text-mute">{hint}</span>
      </div>
      {error ? (
        <div className="px-5 py-6 flex items-center gap-3">
          <span className="flex-1 text-[12.5px] text-danger">{error}</span>
          <button
            onClick={onRetry}
            className="px-2.5 h-7 rounded-md bg-bg hover:bg-border text-[11.5px] text-text-soft"
          >
            重试
          </button>
        </div>
      ) : loading ? (
        <div className="px-5 py-8 text-center text-[13px] text-text-mute">
          加载中…
        </div>
      ) : empty ? (
        <div className="px-5 py-8 text-center text-[13px] text-text-mute">
          {emptyText}
        </div>
      ) : (
        <ul className="divide-y divide-border-soft">{children}</ul>
      )}
    </section>
  );
}

type PurgeTarget =
  | { kind: "chapter"; id: string; title: string }
  | { kind: "work"; id: string; title: string; detail: string };

function PurgeDialog({
  item,
  busy,
  onCancel,
  onConfirm,
}: {
  item: PurgeTarget;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  // 整本书的删除要求手输书名：比一章严重得多，一个确认按钮挡不住惯性点击
  const [typed, setTyped] = useState("");
  // 不可逆操作：Esc 可退，但点遮罩不关（避免手滑关掉后以为自己已经取消了）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm">
      <div className="w-[420px] bg-panel rounded-xl shadow-xl p-5">
        <div className="text-[15px] font-semibold text-text">
          永久删除{item.kind === "work" ? "作品《" + item.title + "》" : "「" + item.title + "」"}？
        </div>
        <div className="mt-2 text-[12.5px] text-text-soft leading-relaxed">
          {item.kind === "work"
            ? `此操作不可恢复：${item.detail}，连同所有卷、章节正文、角色、世界设定、伏笔与体检报告都将被彻底移除。收藏到本作品的灵感与素材会保留为全局条目。`
            : "此操作不可恢复，章节及其全部内容、摘要、AI 历史都将被彻底移除。"}
        </div>
        {item.kind === "work" && (
          <label className="mt-3 block text-[12px] text-text-mute">
            输入作品名确认
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={item.title}
              autoFocus
              className="mt-1 w-full h-8 px-2 rounded-md border border-border bg-bg text-[12.5px] text-text outline-none focus:border-danger"
            />
          </label>
        )}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={onCancel}
            disabled={busy}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={busy || (item.kind === "work" && typed.trim() !== item.title.trim())}
            className="px-3 h-9 rounded-lg bg-danger hover:opacity-90 text-white text-[12.5px] font-medium disabled:opacity-60"
          >
            {busy ? "删除中…" : "永久删除"}
          </button>
        </div>
      </div>
    </div>
  );
}
