"use client";

/**
 * §17.6 编辑器内段落级续写浮条。
 * - 5 个 type 按钮 + 长度切换
 * - 点击 → POST /works/:id/ai-tasks → SSE → 流式 insertContent 到当前光标
 * - 期间显示进度（已写入字数 + 取消按钮）
 *
 * 设计要点：
 * - 任务进行中禁用其他按钮（包括 AI 面板 / 卡住面板，全页只允许一条流）
 * - succeeded / cancelled 后 3s 自动收回；failed 留在原地等用户读完再手动关
 */

import { useEffect, useRef, useState } from "react";
import type { Editor as TiptapEditor } from "@tiptap/react";
import {
  IconPenLine,
  IconZap,
  IconChat,
  IconThought,
  IconToEnd,
} from "./icons";
import { useEditorAITask } from "@/lib/hooks/useEditorAITask";
import { createStreamingInserter } from "@/lib/streaming-insert";
import { comboKeys, useShortcut, useShortcutBinding } from "@/lib/shortcuts";
import { buildPlainTextIndex } from "@/lib/pm-plaintext";
import type { CreateEditorAITaskInput } from "@/lib/api";

type ContinueType = NonNullable<CreateEditorAITaskInput["type"]>;
type Length = NonNullable<CreateEditorAITaskInput["length"]>;

interface Props {
  workId: string;
  chapterId: string | null;
  editor: TiptapEditor | null;
  /** 嵌进编辑器底部状态栏：不带外边距、标签更短 */
  compact?: boolean;
}

const BUTTONS: Array<{
  type: ContinueType;
  label: string;
  hint: string;
  icon: React.ReactNode;
}> = [
  {
    type: "continue_paragraph",
    label: "续写一段",
    hint: "通用续写，推进剧情或情绪",
    icon: <IconPenLine width={13} height={13} />,
  },
  {
    type: "continue_dialog",
    label: "对话",
    hint: "让在场角色你来我往说几轮",
    icon: <IconChat width={13} height={13} />,
  },
  {
    type: "continue_action",
    label: "动作",
    hint: "节奏快短句多的动作 / 战斗",
    icon: <IconZap width={13} height={13} />,
  },
  {
    type: "continue_psych",
    label: "心理",
    hint: "POV 角色的内心判断与决断",
    icon: <IconThought width={13} height={13} />,
  },
  {
    type: "continue_to_end",
    label: "写到章末",
    hint: "把本章合理收尾，并留钩子",
    icon: <IconToEnd width={13} height={13} />,
  },
];

const LENGTHS: Array<{ key: Length; label: string }> = [
  { key: "short", label: "短 (~80字)" },
  { key: "normal", label: "中 (~200字)" },
  { key: "long", label: "长 (~400字)" },
];

export function AIContinueBar({ workId, chapterId, editor, compact }: Props) {
  const [length, setLength] = useState<Length>("normal");
  // 把光标位置在点击瞬间冻结，避免 useCallback 闭包陈旧
  const editorRef = useRef<TiptapEditor | null>(null);
  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // 流式插入器：每次 run 开始重置；处理 \n\n → 段落分隔
  const inserterRef = useRef<ReturnType<typeof createStreamingInserter> | null>(
    null,
  );
  if (!inserterRef.current) {
    inserterRef.current = createStreamingInserter(() => editorRef.current);
  }

  const { state, run, cancel, busy, busyElsewhere } = useEditorAITask({
    workId,
    chapterId,
    getCursorOffset: () => {
      const ed = editorRef.current;
      if (!ed) return undefined;
      // 后端的 cursorOffset 是 Chapter.plainText 的偏移，必须与 pmToPlainText 同口径，
      // 否则 worker 截出来的"光标之前的正文"会整体错位（见 lib/pm-plaintext.ts）
      try {
        return buildPlainTextIndex(ed.state.doc).offsetAt(
          ed.state.selection.from,
        );
      } catch {
        return undefined;
      }
    },
    onDelta: (delta) => {
      inserterRef.current?.push(delta);
    },
    onSucceeded: () => {
      inserterRef.current?.flush();
      // 编辑器内容已经流式插完，本地 onUpdate 会正常触发自动保存。
      // 真写进去东西了才给「丢弃」，空结果给了也是个死按钮
      const n = inserterRef.current?.inserted() ?? 0;
      setInsertedChars(n);
      setCanDiscard(n > 0);
    },
    onFailed: () => {
      inserterRef.current?.reset();
    },
    onCancelled: () => {
      inserterRef.current?.reset();
    },
  });

  const lastTypeRef = useRef<ContinueType>("continue_paragraph");
  const start = (type: ContinueType) => {
    lastTypeRef.current = type;
    setCanDiscard(false);
    setDiscarded(false);
    inserterRef.current?.begin({ asNewParagraph: true });
    run({ type, length });
  };

  /** 重写一次：先把上一版删掉，再用同样的参数跑，省得作者手动清理 */
  const retry = () => {
    inserterRef.current?.discard();
    setCanDiscard(false);
    setDiscarded(false);
    inserterRef.current?.begin({ asNewParagraph: true });
    run({ type: lastTypeRef.current, length });
  };

  /**
   * 刚写完的这一段能不能一键撤掉。
   *
   * 只靠 ⌘Z 是不够的：流式插入会产生几十个 transaction，撤不干净或撤过头，
   * 作者不敢按。这里按插入区间精确删除。
   * 一旦作者自己动了笔就收起来——那时"AI 写的"和"我改的"已经分不开了。
   */
  const [canDiscard, setCanDiscard] = useState(false);
  const [discarded, setDiscarded] = useState(false);
  // 渲染期不能读 ref，完成时快照一份字数
  const [insertedChars, setInsertedChars] = useState(0);

  const discard = () => {
    if (inserterRef.current?.discard()) setDiscarded(true);
    setCanDiscard(false);
  };

  // cancelled / 无可丢弃的 succeeded 3s 后自动收回；
  // canDiscard 期间不倒计时收回——作者需要时间通读刚写完的 200 字，
  // 一旦继续打字或手动点关闭就会自然收起；failed 同样留给用户读完再关。
  const [autoHide, setAutoHide] = useState(false);
  useEffect(() => {
    if (
      state.kind === "cancelled" ||
      (state.kind === "succeeded" && !canDiscard)
    ) {
      const t = setTimeout(() => setAutoHide(true), 3000);
      return () => clearTimeout(t);
    }
    // 用 timeout 而不是同步 setState：同步改会触发级联渲染（react-hooks/set-state-in-effect）
    const t = setTimeout(() => setAutoHide(false), 0);
    return () => clearTimeout(t);
  }, [state.kind, canDiscard]);

  // 作者一动笔，"丢弃"就不再安全：区间里已经混进他自己的修改。
  // 这个监听只在 canDiscard 期间挂着，而那时流已经结束，
  // 所以任何 update 都来自作者本人（或"丢弃"这一次删除，那时也该收起来）。
  useEffect(() => {
    if (!canDiscard || !editor) return;
    const onUpdate = () => setCanDiscard(false);
    editor.on("update", onUpdate);
    return () => {
      editor.off("update", onUpdate);
    };
  }, [canDiscard, editor]);
  // 手动关掉失败提示：记下被关掉的是"哪一条"，新的失败还要照常显示
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const statusKey =
    state.kind === "failed"
      ? `failed:${state.taskId ?? ""}:${state.code}`
      : state.kind;

  const showStatus =
    !autoHide &&
    dismissedKey !== statusKey &&
    state.kind !== "idle" &&
    state.kind !== "starting" /* starting 太短不显示 */;

  // 快捷键（默认 ⌘J）= 点「续写一段」；与按钮同样的锁，忙时静默忽略
  useShortcut(
    "aiContinue",
    () => {
      if (!chapterId || busy || busyElsewhere) return;
      start("continue_paragraph");
    },
    { enabled: !!editor },
  );
  const continueKeys = comboKeys(useShortcutBinding("aiContinue")).join("");

  return (
    <div className={compact ? "relative min-w-0" : "px-6"}>
      <div
        className={`flex items-center ${
          compact
            ? "gap-1 flex-nowrap overflow-x-auto [scrollbar-width:none]"
            : "gap-1.5 flex-wrap"
        }`}
      >
        <span className="text-[11.5px] text-text-mute mr-0.5 shrink-0 whitespace-nowrap">{compact ? "续写" : "AI 续写："}</span>
        {BUTTONS.map((b) => {
          // 两条流同时往一个 Tiptap 文档里写会把正文搅成交错的乱码，
          // 所以别处（AI 面板 / 卡住面板）在跑时这里也要锁住
          const locked = busy || busyElsewhere;
          return (
            <button
              key={b.type}
              disabled={!chapterId || locked}
              onClick={() => start(b.type)}
              title={
                busyElsewhere
                  ? "上方 AI 助手正在跑任务"
                  : b.type === "continue_paragraph"
                    ? `${b.hint}（${continueKeys}）`
                    : b.hint
              }
              className={`group flex items-center gap-1 shrink-0 whitespace-nowrap ${compact ? "h-6 px-1.5 text-[11.5px]" : "h-7 px-2.5 text-[12px]"} rounded-md border transition-colors ${
                locked
                  ? "border-border text-text-mute cursor-not-allowed"
                  : "border-border text-text-soft hover:text-brand hover:border-brand"
              }`}
            >
              <span className={locked ? "" : "group-hover:text-brand"}>
                {b.icon}
              </span>
              {b.label}
            </button>
          );
        })}

        <div className={`${compact ? "ml-1" : "ml-auto"} flex items-center gap-0.5 shrink-0`}>
          {LENGTHS.map((l) => (
            <button
              key={l.key}
              onClick={() => setLength(l.key)}
              disabled={busy}
              title={compact ? l.label : undefined}
              className={`h-6 ${compact ? "px-1.5" : "px-2"} rounded text-[11px] whitespace-nowrap shrink-0 transition-colors ${
                length === l.key
                  ? "bg-brand-soft text-brand font-medium"
                  : "text-text-mute hover:text-text"
              }`}
            >
              {compact ? l.label.slice(0, 1) : l.label}
            </button>
          ))}
        </div>
      </div>

      {showStatus && (
        <div
          className={
            compact
              ? "absolute left-0 bottom-full mb-2.5 z-30 max-w-full inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-panel border border-border shadow-md text-[11.5px] whitespace-nowrap"
              : "mt-2 flex items-center gap-2 text-[11.5px]"
          }
        >
          {state.kind === "streaming" && (
            <>
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-brand animate-pulse shrink-0" />
              <span className="text-text-soft whitespace-nowrap">
                生成中… 已写入 {state.accumulated} 字
              </span>
              <button
                onClick={cancel}
                className="ml-2 text-text-soft hover:text-danger whitespace-nowrap shrink-0"
              >
                取消
              </button>
            </>
          )}
          {state.kind === "succeeded" &&
            (canDiscard ? (
              <>
                <span className="text-success whitespace-nowrap shrink-0">
                  已写入 {insertedChars} 字
                </span>
                <span className="text-text-mute whitespace-nowrap shrink-0">· 不满意？</span>
                <button
                  onClick={retry}
                  className="px-2 h-5 rounded border border-border text-text-soft hover:text-brand hover:border-brand whitespace-nowrap shrink-0"
                >
                  重写一次
                </button>
                <button
                  onClick={discard}
                  className="px-2 h-5 rounded border border-border text-text-soft hover:text-danger hover:border-danger whitespace-nowrap shrink-0"
                >
                  丢弃这段
                </button>
                <span className="text-text-mute whitespace-nowrap shrink-0">继续打字即保留</span>
                <button
                  type="button"
                  onClick={() => setCanDiscard(false)}
                  aria-label="关闭提示"
                  className="ml-1 text-text-mute hover:text-text shrink-0"
                >
                  ×
                </button>
              </>
            ) : (
              <span className="text-success whitespace-nowrap">
                {discarded ? "已丢弃" : "完成"}
              </span>
            ))}
          {state.kind === "cancelled" && (
            <span className="text-text-mute whitespace-nowrap">已取消</span>
          )}
          {state.kind === "failed" && (
            <>
              <span className="text-danger flex-1 min-w-0 truncate" title={state.code}>
                {state.message}
              </span>
              <button
                onClick={() => setDismissedKey(statusKey)}
                aria-label="关闭提示"
                className="shrink-0 text-text-mute hover:text-text"
              >
                ×
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
