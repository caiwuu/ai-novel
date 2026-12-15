"use client";

/**
 * 章节版本历史。
 *
 * 存在的理由：AI 润色 / 改写会把整段直接覆盖，流式插入还会把撤销栈冲深，
 * 作者发现"不如原稿"时基本回不去。这里提供三件事——看得到、比得了、回得去。
 */

import { useCallback, useEffect, useState } from "react";
import type {
  ChapterRevisionDetail,
  ChapterRevisionSummary,
} from "@ai-novel/shared";
import { apiRevisions } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import type { ChapterDetail } from "@ai-novel/shared";

const REASON_LABEL: Record<string, { text: string; cls: string }> = {
  manual: { text: "手动存档", cls: "bg-brand/10 text-brand" },
  pre_ai: { text: "AI 改写前", cls: "bg-warn/15 text-warn" },
  pre_restore: { text: "恢复前", cls: "bg-bg text-text-mute" },
};

/** taskType → 人话，让列表能说清"这一版是被什么动作覆盖之前的样子" */
const TASK_LABEL: Record<string, string> = {
  enhance_conflict: "增强冲突",
  add_excitement: "增加爽点",
  tune_pacing: "调整节奏",
  restyle: "改写风格",
  plant_foreshadow: "埋下伏笔",
  bubble_rewrite: "自由改写",
  polish_full: "整体润色",
  polish_visual: "加强画面感",
  polish_compress: "删水分",
  polish_emotion: "强化情绪",
  polish_ooc: "修正 OOC",
  polish_style: "统一风格",
};

export function RevisionsDialog({
  chapterId,
  chapterTitle,
  open,
  onClose,
  onRestored,
}: {
  chapterId: string;
  chapterTitle: string;
  open: boolean;
  onClose: () => void;
  onRestored: (chapter: ChapterDetail) => void;
}) {
  const [items, setItems] = useState<ChapterRevisionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ChapterRevisionDetail | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const list = await apiRevisions.list(chapterId);
      setItems(list);
      // 打开就直接看最近一版：右边空着让人再点一下，只有一个版本时尤其多余
      if (list[0]) {
        setPreviewingId((cur) => cur ?? list[0].id);
        apiRevisions
          .detail(list[0].id)
          .then((d) => setPreview((cur) => cur ?? d))
          .catch(() => {});
      }
    } catch (e) {
      setError(formatApiError(e, { fallback: "版本列表加载失败" }));
    }
  }, [chapterId]);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setPreviewingId(null);
    setNotice(null);
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const showPreview = async (id: string) => {
    setPreviewingId(id);
    setPreview(null);
    try {
      setPreview(await apiRevisions.detail(id));
    } catch (e) {
      setError(formatApiError(e, { fallback: "读取该版本失败" }));
      setPreviewingId(null);
    }
  };

  const restore = async (id: string) => {
    setBusy(id);
    setNotice(null);
    try {
      const r = await apiRevisions.restore(id);
      onRestored(r.chapter);
      setNotice("已恢复。当前稿在恢复前也存了一份，后悔了可以再回来。");
      await load();
    } catch (e) {
      setError(formatApiError(e, { fallback: "恢复失败" }));
    } finally {
      setBusy(null);
    }
  };

  const saveNow = async () => {
    setBusy("new");
    setNotice(null);
    try {
      const r = await apiRevisions.create(chapterId, { reason: "manual" });
      setNotice(r.skipped ? "内容与最近一版相同，未重复存档" : "已存档");
      await load();
    } catch (e) {
      setError(formatApiError(e, { fallback: "存档失败" }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[560px] bg-panel rounded-xl shadow-xl flex overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 左：版本列表 */}
        <div className="w-[300px] shrink-0 border-r border-border-soft flex flex-col">
          <div className="px-4 py-3 border-b border-border-soft">
            <div className="text-[13px] font-medium text-text">版本历史</div>
            <div className="text-[11px] text-text-mute mt-0.5 truncate">
              {chapterTitle}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {items === null && !error && (
              <div className="text-[12px] text-text-mute p-3">加载中…</div>
            )}
            {items?.length === 0 && (
              <div className="text-[12px] text-text-mute p-3 leading-relaxed">
                还没有任何版本。用 AI 改写或润色时会自动存一份；也可以现在手动存档。
              </div>
            )}
            {items?.map((r) => {
              const label = REASON_LABEL[r.reason] ?? REASON_LABEL.manual;
              const task = r.note ? (TASK_LABEL[r.note] ?? r.note) : null;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => void showPreview(r.id)}
                  className={`w-full text-left px-2.5 py-2 rounded-md border transition-colors ${
                    previewingId === r.id
                      ? "border-brand bg-brand/5"
                      : "border-transparent hover:bg-bg"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] ${label.cls}`}
                    >
                      {label.text}
                    </span>
                    <span className="text-[11px] text-text-mute">
                      {r.wordCount} 字
                    </span>
                  </div>
                  <div className="text-[11.5px] text-text-soft mt-1">
                    {formatTime(r.createdAt)}
                  </div>
                  {task && r.reason === "pre_ai" && (
                    <div className="text-[11px] text-text-mute mt-0.5">
                      被「{task}」覆盖前
                    </div>
                  )}
                </button>
              );
            })}
          </div>
          <div className="p-2 border-t border-border-soft">
            <button
              type="button"
              onClick={() => void saveNow()}
              disabled={busy !== null}
              className="w-full h-8 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong disabled:opacity-50"
            >
              {busy === "new" ? "存档中…" : "把当前正文存一版"}
            </button>
          </div>
        </div>

        {/* 右：预览 */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="px-4 py-3 border-b border-border-soft flex items-center justify-between gap-3">
            <div className="text-[12.5px] text-text-soft truncate">
              {preview
                ? `${formatTime(preview.createdAt)} · ${preview.wordCount} 字`
                : "选择左侧一个版本查看内容"}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {preview && (
                <button
                  type="button"
                  onClick={() => void restore(preview.id)}
                  disabled={busy !== null}
                  className="h-7 px-3 rounded-md bg-brand text-white text-[11.5px] hover:bg-brand-strong disabled:opacity-50"
                >
                  {busy === preview.id ? "恢复中…" : "恢复到这一版"}
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="h-7 px-3 rounded-md border border-border text-[11.5px] text-text-soft hover:text-text"
              >
                关闭
              </button>
            </div>
          </div>

          {(notice || error) && (
            <div
              className={`px-4 py-2 text-[11.5px] ${
                error ? "text-danger bg-danger/5" : "text-success bg-success/5"
              }`}
            >
              {error ?? notice}
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {previewingId && !preview && (
              <div className="text-[12px] text-text-mute">读取中…</div>
            )}
            {preview && (
              <div className="text-[13px] text-text leading-[1.9] whitespace-pre-wrap">
                {preview.plainText || "（这一版正文为空）"}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const sameDay = new Date().toDateString() === d.toDateString();
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (sameDay) return `今天 ${hhmm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hhmm}`;
}
