"use client";

/**
 * 作品卡「更多操作」菜单（Dashboard 卡片 / 我的小说 grid + list 共用）。
 * 目前唯一动作 = 删除作品（软删，二次确认）。
 * 放在 <Link> 内使用时注意外层已 stopPropagation。
 */
import { useEffect, useRef, useState } from "react";
import { IconMore } from "./icons";
import { apiWorks } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";

interface Props {
  workId: string;
  workTitle: string;
  /** 删除成功后回调（父组件从列表移除） */
  onDeleted: (workId: string) => void;
  /** 按钮外观：dark = 封面右上角半透明款；plain = 列表行灰色款 */
  variant?: "dark" | "plain";
}

export function WorkCardMenu({ workId, workTitle, onDeleted, variant = "dark" }: Props) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setConfirming(false);
      setError(null);
    };
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, busy]);

  const doDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiWorks.remove(workId);
      setOpen(false);
      onDeleted(workId);
    } catch (e) {
      setError(formatApiError(e, { fallback: "删除失败，请重试" }));
    } finally {
      setBusy(false);
    }
  };

  const btnCls =
    variant === "dark"
      ? "w-7 h-7 grid place-items-center rounded-md bg-black/25 hover:bg-black/40 text-white backdrop-blur transition-colors"
      : "w-7 h-7 grid place-items-center rounded-md text-text-soft hover:bg-bg transition-colors";

  return (
    <div
      ref={ref}
      className="relative"
      onClick={(e) => {
        // 卡片外层可能是 <Link>，全部拦下
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button
        type="button"
        aria-label="更多操作"
        onClick={() => {
          setOpen((v) => !v);
          setConfirming(false);
          setError(null);
        }}
        className={btnCls}
      >
        <IconMore width={14} height={14} />
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 z-40 w-[220px] bg-panel border border-border rounded-lg shadow-xl py-1.5 text-left">
          {!confirming ? (
            <button
              onClick={() => setConfirming(true)}
              className="w-full px-3 py-2 text-left text-[12.5px] text-danger hover:bg-danger/5 transition-colors"
            >
              删除作品…
            </button>
          ) : (
            <div className="px-3 py-2">
              <div className="text-[12.5px] text-text leading-relaxed">
                确认删除《{workTitle}》？
              </div>
              <div className="text-[11px] text-text-mute mt-1">
                作品会从列表中移除，章节内容原样保留；之后可以在
                <span className="text-text-soft">回收站</span>里恢复。
              </div>
              {error && (
                <div className="text-[11px] text-danger mt-1.5">{error}</div>
              )}
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  onClick={doDelete}
                  disabled={busy}
                  className="px-3 h-7 rounded-md bg-danger text-white text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
                >
                  {busy ? "删除中…" : "确认删除"}
                </button>
                <button
                  onClick={() => {
                    setConfirming(false);
                    setError(null);
                  }}
                  disabled={busy}
                  className="px-3 h-7 rounded-md border border-border text-[12px] text-text-soft hover:bg-bg disabled:opacity-50"
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
