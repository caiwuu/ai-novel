"use client";

/**
 * §19.5 inspire 候选弹层。
 *
 * - inspire_openings / event / villain / supporting / punchline / twist：output={ items: [...] }
 * - stuck_suggestions：output={ suggestions: [...] }
 *
 * 显示形态：固定在 Editor 中心稍偏的浮层，带"插入光标处 / 复制 / 关闭"按钮。
 * 由父组件在 useEditorAITask onSucceeded 拿到 output 后传进来。
 */
import { useEffect, useState } from "react";
import { IconArrowRight } from "../icons";
import { apiInspirations } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import type { InspirationKind } from "@ai-novel/shared";

export type InspireKind =
  | "inspire_openings"
  | "inspire_event"
  | "inspire_villain"
  | "inspire_supporting"
  | "inspire_punchline"
  | "inspire_twist"
  | "continue_variants";

interface OpeningItem {
  title: string;
  opening: string;
  hook: string;
}
interface EventItem {
  event: string;
  why: string;
  impact: string;
}
interface VillainItem {
  name: string;
  motive: string;
  weapon: string;
  twist: string;
}
interface SupportingItem {
  name: string;
  role: string;
  hook: string;
}
interface PunchlineItem {
  line: string;
  scene: string;
}
interface TwistItem {
  twist: string;
  foreshadowNeeded: string;
}
interface VariantItem {
  direction: string;
  text: string;
}

type AnyItem =
  | OpeningItem
  | EventItem
  | VillainItem
  | SupportingItem
  | PunchlineItem
  | TwistItem
  | VariantItem;

interface Props {
  kind: InspireKind;
  items: AnyItem[];
  /** 选中候选 → 取一段文本插入正文（光标处） */
  onInsert: (text: string) => void;
  onClose: () => void;
  /** M7.4a：收藏归属的作品；缺省时存为全局灵感 */
  workId?: string;
}

/** InspireKind（任务 type）→ 灵感库 kind */
const KIND_TO_INSPIRATION: Record<InspireKind, InspirationKind> = {
  inspire_openings: "opening",
  inspire_event: "event",
  inspire_villain: "villain",
  inspire_supporting: "supporting",
  inspire_punchline: "punchline",
  inspire_twist: "twist",
  continue_variants: "custom",
};

export function InspireCandidatesPopover({
  kind,
  items,
  onInsert,
  onClose,
  workId,
}: Props) {
  const [picked, setPicked] = useState<number | null>(null);
  // M7.4a：收藏状态。idle → saving → done/error（按候选下标记录）
  const [collected, setCollected] = useState<Record<number, "saving" | "done" | "error">>({});
  // 收藏失败的原因：VALIDATION_FAILED 这类重试多少次都不会成功，得让用户看到
  const [collectError, setCollectError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Esc 关闭：与 ToolsHost 的 modal、工具栏下拉保持一致
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const collect = async (idx: number) => {
    if (collected[idx] === "saving" || collected[idx] === "done") return;
    setCollected((c) => ({ ...c, [idx]: "saving" }));
    setCollectError(null);
    try {
      const { title, content } = toInspirationDraft(kind, items[idx]);
      await apiInspirations.create({
        workId: workId ?? null,
        kind: KIND_TO_INSPIRATION[kind],
        title,
        content,
        source: "ai",
      });
      setCollected((c) => ({ ...c, [idx]: "done" }));
    } catch (e) {
      setCollected((c) => ({ ...c, [idx]: "error" }));
      setCollectError(formatApiError(e, { fallback: "收藏失败，请重试" }));
    }
  };

  const copyPicked = async () => {
    if (picked == null) return;
    const text = pickInsertText(kind, items[picked]);
    try {
      // 可选链：HTTP（局域网 IP / Docker 单机部署）下 navigator.clipboard 是 undefined
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCollectError("复制失败，请手动选中文本复制");
    }
  };

  const titles: Record<InspireKind, string> = {
    inspire_openings: "5 个开场候选",
    inspire_event: "5 个突发事件",
    inspire_villain: "3 个反派候选",
    inspire_supporting: "5 个配角候选",
    inspire_punchline: "5 句金句",
    inspire_twist: "3 个反转候选",
    continue_variants: "3 个续写走向",
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={titles[kind]}
      className="fixed top-24 left-1/2 -translate-x-1/2 z-50 w-[min(620px,calc(100vw-32px))] max-h-[70vh] flex flex-col bg-panel border border-border rounded-2xl shadow-2xl"
    >
      <div className="flex items-center justify-between px-5 py-3 border-b border-border-soft">
        <div className="text-[14px] font-semibold">
          {titles[kind]}
          <span className="text-[12px] text-text-mute font-normal ml-2">
            {items.length} 条
          </span>
        </div>
        <button
          onClick={onClose}
          className="text-text-mute hover:text-text text-[12px]"
        >
          关闭
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-2">
        {items.map((it, i) => {
          const active = picked === i;
          const state = collected[i];
          return (
            <div
              key={i}
              role="button"
              tabIndex={0}
              onClick={() => setPicked(i)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") setPicked(i);
              }}
              className={`relative w-full text-left px-4 py-3 border rounded-lg transition-colors cursor-pointer group ${
                active
                  ? "border-brand bg-brand-soft/40"
                  : "border-border hover:border-brand/60"
              }`}
            >
              {renderItem(kind, it)}
              {/* M7.4a 单条收藏（悬停或已收藏时可见） */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  void collect(i);
                }}
                disabled={state === "saving" || state === "done"}
                title={state === "done" ? "已收藏到灵感库" : "收藏到灵感库"}
                className={`absolute top-2 right-2 px-2 py-0.5 text-[11px] rounded-md border transition-all ${
                  state === "done"
                    ? "border-green-300 bg-green-50 text-green-600 opacity-100"
                    : state === "error"
                      ? "border-danger/40 text-danger opacity-100"
                      : "border-border bg-panel text-text-mute opacity-0 group-hover:opacity-100 hover:text-brand hover:border-brand/60"
                }`}
              >
                {state === "done"
                  ? "✓ 已收藏"
                  : state === "saving"
                    ? "收藏中…"
                    : state === "error"
                      ? "重试收藏"
                      : "☆ 收藏"}
              </button>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 px-5 py-3 border-t border-border-soft">
        <span
          className={`text-[11.5px] mr-auto ${collectError ? "text-danger" : "text-text-mute"}`}
        >
          {collectError ?? "选中后可插入正文；悬停候选可「☆ 收藏」到灵感库"}
        </span>
        <button
          onClick={() => void copyPicked()}
          disabled={picked == null}
          className="px-3 py-1.5 text-[12.5px] rounded-md border border-border hover:bg-bg disabled:opacity-50"
        >
          {copied ? "已复制 ✓" : "复制"}
        </button>
        <button
          onClick={() => {
            if (picked == null) return;
            onInsert(pickInsertText(kind, items[picked]));
            onClose();
          }}
          disabled={picked == null}
          className="flex items-center gap-1 px-3 py-1.5 text-[12.5px] rounded-md bg-brand text-white hover:bg-brand-strong disabled:opacity-50"
        >
          插入光标处
          <IconArrowRight width={12} height={12} />
        </button>
      </div>
    </div>
  );
}

function renderItem(kind: InspireKind, it: AnyItem) {
  switch (kind) {
    case "inspire_openings": {
      const o = it as OpeningItem;
      return (
        <>
          <div className="text-[13px] font-medium">{o.title}</div>
          <div className="text-[12.5px] text-text-soft mt-1.5 leading-relaxed">
            {o.opening}
          </div>
          <div className="text-[11.5px] text-text-mute mt-1.5 italic">
            钩子：{o.hook}
          </div>
        </>
      );
    }
    case "inspire_event": {
      const e = it as EventItem;
      return (
        <>
          <div className="text-[13px] font-medium">{e.event}</div>
          <div className="text-[11.5px] text-text-mute mt-1.5">
            <span className="text-text-soft">原因：</span>
            {e.why}
          </div>
          <div className="text-[11.5px] text-text-mute mt-0.5">
            <span className="text-text-soft">搅动：</span>
            {e.impact}
          </div>
        </>
      );
    }
    case "inspire_villain": {
      const v = it as VillainItem;
      return (
        <>
          <div className="text-[13px] font-medium">{v.name}</div>
          <div className="text-[11.5px] text-text-mute mt-1.5 grid grid-cols-1 gap-1">
            <div>
              <span className="text-text-soft">动机：</span>
              {v.motive}
            </div>
            <div>
              <span className="text-text-soft">杀手锏：</span>
              {v.weapon}
            </div>
            <div>
              <span className="text-text-soft">反转：</span>
              {v.twist}
            </div>
          </div>
        </>
      );
    }
    case "inspire_supporting": {
      const s = it as SupportingItem;
      return (
        <>
          <div className="text-[13px] font-medium">
            {s.name}
            <span className="text-[11.5px] text-text-mute ml-2">{s.role}</span>
          </div>
          <div className="text-[11.5px] text-text-mute mt-1">
            <span className="text-text-soft">钩子：</span>
            {s.hook}
          </div>
        </>
      );
    }
    case "inspire_punchline": {
      const p = it as PunchlineItem;
      return (
        <>
          <div className="text-[14px] font-medium leading-relaxed">{p.line}</div>
          <div className="text-[11.5px] text-text-mute mt-1.5">
            <span className="text-text-soft">场景：</span>
            {p.scene}
          </div>
        </>
      );
    }
    case "inspire_twist": {
      const t = it as TwistItem;
      return (
        <>
          <div className="text-[12.5px] text-text leading-relaxed">{t.twist}</div>
          <div className="text-[11.5px] text-text-mute mt-1.5">
            <span className="text-text-soft">需要的伏笔：</span>
            {t.foreshadowNeeded}
          </div>
        </>
      );
    }
    case "continue_variants": {
      const v = it as VariantItem;
      return (
        <>
          <div className="text-[13px] font-medium">走向：{v.direction}</div>
          <div className="text-[12.5px] text-text-soft mt-1.5 leading-relaxed whitespace-pre-wrap">
            {v.text}
          </div>
        </>
      );
    }
  }
}

/** M7.4a：候选 → 灵感库草稿（title ≤ 40 字 + 结构化 content） */
function toInspirationDraft(
  kind: InspireKind,
  it: AnyItem,
): { title: string; content: string } {
  const clip = (s: string, n = 40) => (s.length > n ? s.slice(0, n) + "…" : s);
  switch (kind) {
    case "inspire_openings": {
      const o = it as OpeningItem;
      return { title: clip(o.title), content: `${o.opening}\n\n钩子：${o.hook}` };
    }
    case "inspire_event": {
      const e = it as EventItem;
      return {
        title: clip(e.event),
        content: `${e.event}\n\n原因：${e.why}\n搅动：${e.impact}`,
      };
    }
    case "inspire_villain": {
      const v = it as VillainItem;
      return {
        title: clip(v.name),
        content: `动机：${v.motive}\n杀手锏：${v.weapon}\n反转：${v.twist}`,
      };
    }
    case "inspire_supporting": {
      const s = it as SupportingItem;
      return { title: clip(`${s.name}（${s.role}）`), content: s.hook };
    }
    case "inspire_punchline": {
      const p = it as PunchlineItem;
      return { title: clip(p.line), content: `${p.line}\n\n场景：${p.scene}` };
    }
    case "inspire_twist": {
      const t = it as TwistItem;
      return {
        title: clip(t.twist),
        content: `${t.twist}\n\n需要的伏笔：${t.foreshadowNeeded}`,
      };
    }
    case "continue_variants": {
      const v = it as VariantItem;
      return { title: clip(`续写走向：${v.direction}`), content: v.text };
    }
  }
}

/** 选中候选后插入到正文的"完整文本" */
function pickInsertText(kind: InspireKind, it: AnyItem): string {
  switch (kind) {
    case "inspire_openings":
      return (it as OpeningItem).opening;
    case "inspire_event": {
      const e = it as EventItem;
      return `${e.event}（${e.impact}）`;
    }
    case "inspire_villain": {
      const v = it as VillainItem;
      return `${v.name}：${v.motive}\n手段：${v.weapon}\n反转：${v.twist}`;
    }
    case "inspire_supporting": {
      const s = it as SupportingItem;
      return `${s.name}（${s.role}）：${s.hook}`;
    }
    case "inspire_punchline":
      return (it as PunchlineItem).line;
    case "inspire_twist": {
      const t = it as TwistItem;
      return `反转：${t.twist}\n需要伏笔：${t.foreshadowNeeded}`;
    }
    case "continue_variants":
      return (it as VariantItem).text;
  }
}
