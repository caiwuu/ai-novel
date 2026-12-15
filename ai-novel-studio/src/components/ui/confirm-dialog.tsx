"use client";

import { useEffect, type ReactNode } from "react";

interface ConfirmDialogProps {
  title: string;
  description: ReactNode;
  confirmText?: string;
  cancelText?: string;
  tone?: "brand" | "danger";
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * 统一二次确认弹层，替代浏览器原生 window.confirm()。
 */
export function ConfirmDialog({
  title,
  description,
  confirmText = "确定",
  cancelText = "取消",
  tone = "brand",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-black/30 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-[380px] max-w-full bg-panel border border-border rounded-xl shadow-xl p-5">
        <div className="text-[14px] font-semibold text-text">{title}</div>
        <div className="mt-2 text-[12.5px] text-text-soft leading-relaxed whitespace-pre-wrap break-words">
          {description}
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 h-8 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft whitespace-nowrap shrink-0"
          >
            {cancelText}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`px-3.5 h-8 rounded-lg text-white text-[12.5px] font-medium whitespace-nowrap shrink-0 ${
              tone === "danger"
                ? "bg-danger hover:opacity-90"
                : "bg-brand hover:bg-brand-strong"
            }`}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
