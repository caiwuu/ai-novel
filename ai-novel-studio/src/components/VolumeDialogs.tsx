"use client";

import { useEffect, useState } from "react";
import { type VolumeSummary } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";

export interface VolumeFormInput {
  title: string;
  description: string | null;
  targetChapters: number | null;
}

/** Esc 关闭。提交进行中不响应，避免关掉正在跑的操作。 */
function useEscToClose(onClose: () => void, disabled: boolean) {
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, disabled]);
}

export function VolumeFormDialog({
  mode,
  initial,
  onClose,
  onSubmit,
}: {
  mode: "create" | "edit";
  initial?: VolumeSummary;
  onClose: () => void;
  onSubmit: (input: VolumeFormInput) => Promise<void>;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [targetChapters, setTargetChapters] = useState<string>(
    initial?.targetChapters != null ? String(initial.targetChapters) : "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscToClose(onClose, submitting);

  const submit = async () => {
    if (submitting) return;
    const t = title.trim();
    if (t.length === 0) {
      setError("卷标题不能为空");
      return;
    }
    let tc: number | null = null;
    if (targetChapters.trim().length > 0) {
      const n = Number(targetChapters);
      if (!Number.isFinite(n) || n < 1) {
        setError("目标章数需为正整数");
        return;
      }
      tc = Math.floor(n);
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        title: t,
        description: description.trim() || null,
        targetChapters: tc,
      });
    } catch (e) {
      setError(formatApiError(e, { fallback: "保存失败" }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="w-[440px] bg-panel rounded-xl shadow-xl p-5"
      >
        <div className="text-[15px] font-semibold text-text">
          {mode === "create" ? "新建卷" : "编辑卷"}
        </div>
        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="text-[12px] text-text-soft">卷标题 *</span>
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={submitting}
              maxLength={80}
              placeholder="例如:卷二·风起"
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 h-9 text-[13px] outline-none focus:border-brand"
            />
          </label>
          <label className="block">
            <span className="text-[12px] text-text-soft">卷描述(选填)</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={submitting}
              maxLength={2000}
              rows={3}
              placeholder="本卷主线 / 关键事件 / 收尾节点等"
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 py-2 text-[12.5px] outline-none focus:border-brand resize-y"
            />
          </label>
          <label className="block">
            <span className="text-[12px] text-text-soft">目标章数(选填)</span>
            <input
              value={targetChapters}
              onChange={(e) => setTargetChapters(e.target.value)}
              disabled={submitting}
              type="number"
              min={1}
              placeholder="留空则不设上限"
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 h-9 text-[13px] outline-none focus:border-brand"
            />
          </label>
          {error && <div className="text-[12px] text-danger">{error}</div>}
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-3 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[12.5px] font-medium disabled:opacity-60"
          >
            {submitting ? "保存中…" : mode === "create" ? "创建" : "保存"}
          </button>
        </div>
      </form>
    </div>
  );
}

export function DeleteVolumeDialog({
  volume,
  chapterCount,
  fallbackVolumeTitle,
  onClose,
  onConfirm,
}: {
  volume: { id: string; title: string };
  /** 卷下未删章节数,用于显示"会迁移 N 章" */
  chapterCount: number;
  /** 章节实际会迁到哪一卷（后端优先上一卷，首卷则是下一卷）；算不出来时给 null */
  fallbackVolumeTitle?: string | null;
  onClose: () => void;
  onConfirm: () => Promise<{ ok: true; migratedChapters: number }>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscToClose(onClose, submitting);

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      // VOLUME_HAS_NO_FALLBACK 等业务码的中文文案统一由 formatApiError 提供
      setError(formatApiError(e, { fallback: "删除失败" }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-[440px] bg-panel rounded-xl shadow-xl p-5"
      >
        <div className="text-[15px] font-semibold text-text">
          删除卷"{volume.title}"?
        </div>
        <div className="mt-2 text-[12.5px] text-text-soft leading-relaxed">
          {chapterCount > 0
            ? fallbackVolumeTitle
              ? `本卷下的 ${chapterCount} 章会被迁到《${fallbackVolumeTitle}》末尾,章节本身不丢失。`
              : `本卷下的 ${chapterCount} 章会被迁到相邻卷末尾,章节本身不丢失。`
            : "本卷下没有章节,可以放心删除。"}
        </div>
        {error && <div className="mt-2 text-[12px] text-danger">{error}</div>}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            disabled={submitting}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            onClick={submit}
            disabled={submitting}
            className="px-3 h-9 rounded-lg bg-danger hover:opacity-90 text-white text-[12.5px] font-medium disabled:opacity-60"
          >
            {submitting ? "删除中…" : "删除"}
          </button>
        </div>
      </div>
    </div>
  );
}
