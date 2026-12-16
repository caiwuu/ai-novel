"use client";

import { useEffect, useState } from "react";
import { apiBase } from "@/lib/api";

const DISMISS_KEY = "ai-novel:dismissed-announcement";

/**
 * 全站顶部公告条：从 GET /api/v1/site/public 读取后台配置的公告。
 * 公告内容为空或用户已手动关闭同内容公告时不渲染。
 */
export function SiteAnnouncementBanner() {
  const [text, setText] = useState<string>("");

  useEffect(() => {
    let alive = true;
    fetch(`${apiBase()}/site/public`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { announcement?: string } | null) => {
        if (!alive) return;
        const msg = data?.announcement?.trim() ?? "";
        if (!msg) return;
        const dismissed =
          typeof window !== "undefined"
            ? localStorage.getItem(DISMISS_KEY)
            : null;
        if (dismissed === msg) return;
        setText(msg);
      })
      .catch(() => {
        // 公告读取失败静默降级，不影响主业务
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!text) return null;

  return (
    <div className="bg-brand-soft/80 border-b border-brand/20 px-4 py-1.5 text-[12px] text-brand flex items-center justify-center gap-3 shrink-0">
      <span className="px-1.5 py-0.5 rounded bg-brand text-white text-[10px] font-medium shrink-0">
        公告
      </span>
      <span className="truncate">{text}</span>
      <button
        type="button"
        onClick={() => {
          try {
            localStorage.setItem(DISMISS_KEY, text);
          } catch {
            // ignore
          }
          setText("");
        }}
        aria-label="关闭公告"
        className="text-brand/70 hover:text-brand shrink-0 text-[14px] leading-none"
      >
        ×
      </button>
    </div>
  );
}
