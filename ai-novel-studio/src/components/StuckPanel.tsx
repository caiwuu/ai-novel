"use client";

/**
 * §19.5 "我卡住了"面板。
 *
 * 打开时立刻跑 stuck_suggestions task，渲染真实候选。
 *   - kind=continue / inspire_event / polish：点击 → 通过 onRunTask 跑对应 type
 *   - kind=outline：navigate（href 走白名单校验 + 补 ?work=）
 *   - kind=rest：纯文案，不可点
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { IconStuck, IconArrowRight, IconLightning } from "./icons";
import { ScrollArea } from "./ui/scroll-area";
import { useEditorAITask } from "@/lib/hooks/useEditorAITask";
import type { EditorAITaskType } from "@ai-novel/shared";

/**
 * 建议里的 href 是 LLM 直接输出的字符串（schema 只约束了 z.string()）。
 * 正文有可能被间接注入，`window.location.href = "javascript:…"` 会在本站 origin 下执行，
 * 所以这里只放行站内的相对路径。
 */
function safeInternalPath(href: string): string | null {
  if (!href.startsWith("/")) return null;
  if (href.startsWith("//") || href.startsWith("/\\")) return null;
  if (href.length > 256) return null;
  return href;
}

interface StuckSuggestionItem {
  kind: "continue" | "inspire_event" | "polish" | "outline" | "rest";
  text: string;
  action?:
    | { type: "run_task"; taskType: string }
    | { type: "navigate"; href: string };
}

interface Props {
  open: boolean;
  onClose: () => void;
  workId?: string;
  chapterId?: string;
  /** 父级负责真正执行（带 selection / cursor），子组件只负责告诉它 type */
  onRunTask?: (taskType: EditorAITaskType) => void;
}

export function StuckPanel({ open, onClose, workId, chapterId, onRunTask }: Props) {
  const [suggestions, setSuggestions] = useState<StuckSuggestionItem[] | null>(null);

  const { state, run, cancel, busy, busyElsewhere } = useEditorAITask({
    workId,
    chapterId,
    onSucceeded: (out) => {
      const o = out as { suggestions?: StuckSuggestionItem[] };
      setSuggestions(o.suggestions ?? []);
    },
  });

  // 打开时跑一次
  useEffect(() => {
    if (!open) return;
    if (!workId || !chapterId) return;
    setSuggestions(null);
    run({ type: "stuck_suggestions" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workId, chapterId]);

  if (!open) return null;

  const loading = busy;
  const failed = state.kind === "failed";

  return (
    <div className="absolute right-6 bottom-16 z-30 w-[380px] bg-panel rounded-xl shadow-xl border border-border overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border-soft">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-brand-soft text-brand grid place-items-center">
            <IconStuck width={14} height={14} />
          </div>
          <div>
            <div className="text-[13px] font-semibold">卡壳了？我来帮你</div>
            <div className="text-[11px] text-text-mute">
              基于当前章节上下文 AI 生成
            </div>
          </div>
        </div>
        <button
          onClick={onClose}
          className="w-7 h-7 grid place-items-center rounded text-text-mute hover:bg-bg hover:text-text text-lg leading-none"
          aria-label="关闭"
        >
          ×
        </button>
      </div>

      <ScrollArea className="max-h-[420px]">
        {loading && (
          <div className="px-5 py-8 text-[12.5px] text-text-mute text-center">
            正在结合本章上下文生成建议…
            <div className="mt-2">
              {/* 任务卡死时"换一批"是 disabled 的，这里必须给一个出口 */}
              <button
                onClick={() => void cancel()}
                className="text-[12px] text-text-mute hover:text-danger underline"
              >
                取消
              </button>
            </div>
          </div>
        )}
        {failed && (
          <div className="px-5 py-6 text-[12.5px] text-danger text-center">
            <div title={state.code}>{state.message}</div>
            <button
              onClick={() => {
                if (!workId || !chapterId) return;
                setSuggestions(null);
                run({ type: "stuck_suggestions" });
              }}
              disabled={busyElsewhere}
              className="mt-2 text-[12px] text-brand hover:underline disabled:opacity-50"
            >
              重试
            </button>
          </div>
        )}
        {suggestions && suggestions.length === 0 && (
          <div className="px-5 py-6 text-[12.5px] text-text-mute text-center">
            暂时没有建议
          </div>
        )}
        {suggestions && suggestions.length > 0 && (
          <ul className="px-3 py-2 space-y-1">
            {suggestions.map((s, i) => (
              <li key={i}>
                <SuggestionRow
                  s={s}
                  workId={workId}
                  onRunTask={onRunTask}
                  onClose={onClose}
                />
              </li>
            ))}
          </ul>
        )}
      </ScrollArea>

      <div className="px-4 py-2.5 bg-bg/50 flex items-center justify-between text-[11.5px] text-text-mute">
        <button
          onClick={() => {
            if (!workId || !chapterId) return;
            setSuggestions(null);
            run({ type: "stuck_suggestions" });
          }}
          disabled={loading || busyElsewhere}
          title={busyElsewhere ? "编辑器里有别的 AI 任务在跑" : undefined}
          className="text-brand hover:underline disabled:opacity-50"
        >
          换一批 →
        </button>
        <span className="flex items-center gap-1 text-text-mute">
          <IconLightning width={11} height={11} />
          AI 实时
        </span>
      </div>
    </div>
  );
}

function SuggestionRow({
  s,
  workId,
  onRunTask,
  onClose,
}: {
  s: StuckSuggestionItem;
  workId?: string;
  onRunTask?: (taskType: EditorAITaskType) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const colorOf: Record<StuckSuggestionItem["kind"], string> = {
    continue: "text-brand",
    inspire_event: "text-orange-500",
    polish: "text-blue-500",
    outline: "text-pink-500",
    rest: "text-text-mute",
  };

  const navTo =
    s.action?.type === "navigate" ? safeInternalPath(s.action.href) : null;
  const clickable =
    (s.action?.type === "run_task" && !!onRunTask) || !!navTo;

  const handleClick = () => {
    if (!s.action) return;
    if (s.action.type === "run_task" && onRunTask) {
      onRunTask(s.action.taskType as EditorAITaskType);
      return;
    }
    if (!navTo) return;
    // (work) 子路由必须带 ?work=；用 router.push 而不是整页跳转，
    // 否则正文里还没 flush 的改动会跟着页面一起丢
    const url =
      workId && !navTo.includes("work=")
        ? `${navTo}${navTo.includes("?") ? "&" : "?"}work=${workId}`
        : navTo;
    onClose();
    router.push(url);
  };

  return (
    <button
      onClick={handleClick}
      disabled={!clickable}
      className={`w-full text-left flex items-start gap-2 px-2.5 py-2 rounded-md group ${
        clickable
          ? "hover:bg-bg cursor-pointer"
          : "cursor-default opacity-90"
      }`}
    >
      <span
        className={`text-[10.5px] font-semibold mt-0.5 w-12 shrink-0 ${colorOf[s.kind]}`}
      >
        {labelOf(s.kind)}
      </span>
      <span className="flex-1 text-[12.5px] text-text-soft group-hover:text-text leading-relaxed">
        {s.text}
      </span>
      {clickable && (
        <IconArrowRight
          width={12}
          height={12}
          className="text-text-mute group-hover:text-brand mt-1 shrink-0"
        />
      )}
    </button>
  );
}

function labelOf(k: StuckSuggestionItem["kind"]): string {
  switch (k) {
    case "continue":
      return "续写";
    case "inspire_event":
      return "突发";
    case "polish":
      return "润色";
    case "outline":
      return "看大纲";
    case "rest":
      return "歇会儿";
  }
}
