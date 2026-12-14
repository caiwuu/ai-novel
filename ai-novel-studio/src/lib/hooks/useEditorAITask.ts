"use client";

/**
 * §17.6 编辑器段落级 AI 任务的统一前端 hook。
 *
 * 用法：
 *   const { run, state, cancel } = useEditorAITask({
 *     workId,
 *     chapterId,
 *     getCursorOffset: () => editor.state.selection.from,
 *     onDelta: (delta) => editor.commands.insertContent(delta),
 *     onSucceeded: (output) => { /* 流式：output={text}; 候选：output={items} *\/ },
 *   });
 *   run({ type: "continue_paragraph", length: "normal" });
 *   run({ type: "bubble_rewrite", selection: { from, to }, hint: "更口语化" });
 *   run({ type: "inspire_openings" });
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { apiAiTasks, ApiError, ssePathForTask, type CreateEditorAITaskInput } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import type { ErrorCode } from "@ai-novel/shared";

/** 连续这么多次 SSE 连接错误后判定链路已断（浏览器默认约 3 秒重连一次） */
const MAX_SSE_ERRORS = 3;

/**
 * 多久收不到任何事件就认定任务已经死了。
 * worker 侧 LLM 超时 90s，json 任务最多反馈式重试一次（≈180s），
 * 所以这只是"worker 挂了 / 事件全丢了"的兜底，不参与正常判定。
 */
const WATCHDOG_MS = 240_000;

/**
 * 全页只允许一个编辑器 AI 任务在跑。
 *
 * 写作页同时挂着三个 hook 实例（AI 面板 / 续写条 / 卡住面板），各自的 busy 只管自己。
 * 放任两条流并行，delta 会交错写进同一个 Tiptap 文档；rewrite 那条还会拿
 * 另一条流插入前算出的坐标去替换，删掉的是错误的一段正文。
 */
let activeOwner: object | null = null;
const activeListeners = new Set<() => void>();

function subscribeActive(l: () => void): () => void {
  activeListeners.add(l);
  return () => {
    activeListeners.delete(l);
  };
}
const getActiveOwner = () => activeOwner;
const getServerActiveOwner = () => null;

function acquireActive(owner: object): boolean {
  if (activeOwner === owner) return true;
  if (activeOwner) return false;
  activeOwner = owner;
  activeListeners.forEach((l) => l());
  return true;
}

function releaseActive(owner: object): void {
  if (activeOwner !== owner) return;
  activeOwner = null;
  activeListeners.forEach((l) => l());
}

/** 把后端错误码 / 英文 message 翻成人话（SSE 与 POST 两条失败路径共用） */
function localize(code: string, message: string): string {
  return formatApiError(
    new ApiError({ code: code as ErrorCode, message, status: 0 }),
    { fallback: "AI 任务失败，请重试" },
  );
}

export type EditorAITaskState =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "streaming"; taskId: string; accumulated: number }
  | { kind: "succeeded"; taskId: string; output: unknown }
  | { kind: "failed"; taskId?: string; code: string; message: string }
  | { kind: "cancelled"; taskId?: string; reason: EditorAITaskCancelReason };

/** user = 用户点了取消；chapter_changed = 章节已切走，写入被强行终止 */
export type EditorAITaskCancelReason = "user" | "chapter_changed";

interface UseEditorAITaskOpts {
  workId: string | null | undefined;
  chapterId: string | null | undefined;
  getCursorOffset?: () => number | undefined;
  /** 每次 SSE delta 调一次（仅 continue_* / rewrite_* / polish_* 流式 task） */
  onDelta?: (delta: string) => void;
  /**
   * 任务结束。output 形态取决于 task type：
   *   - continue_*：{ text }
   *   - rewrite_* / polish_*：{ text, origLength, newLength }
   *   - inspire_*：{ items: [...] } 或 { suggestions: [...] }
   */
  onSucceeded?: (output: unknown) => void;
  /** message 已中文化，可直接展示给用户；code 只适合放 title / 上报 */
  onFailed?: (code: string, message: string) => void;
  /** 任务被取消。破坏性任务（rewrite/polish）据此丢弃缓冲。 */
  onCancelled?: (reason: EditorAITaskCancelReason) => void;
}

export function useEditorAITask(opts: UseEditorAITaskOpts) {
  const [state, setState] = useState<EditorAITaskState>({ kind: "idle" });
  const esRef = useRef<EventSource | null>(null);
  const taskIdRef = useRef<string | null>(null);
  // starting 阶段（POST 未返回）就点了取消：记账，等 taskId 到手立刻撤销
  const cancelRequestedRef = useRef(false);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 并发注册表里的身份标识（每个 hook 实例一个稳定引用）
  const [ownerId] = useState<object>(() => ({}));

  const owner = useSyncExternalStore(
    subscribeActive,
    getActiveOwner,
    getServerActiveOwner,
  );
  const busyElsewhere = owner !== null && owner !== ownerId;

  // 永远拿最新 callbacks
  const cbRef = useRef(opts);
  useEffect(() => {
    cbRef.current = opts;
  }, [opts]);

  const closeStream = useCallback(() => {
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    if (esRef.current) {
      try {
        esRef.current.close();
      } catch {
        /* ignore */
      }
      esRef.current = null;
    }
  }, []);

  /** 任何终态都要走这里：关流 + 让出全局占用，否则其它入口会被永久锁死 */
  const settle = useCallback(() => {
    closeStream();
    taskIdRef.current = null;
    releaseActive(ownerId);
  }, [closeStream, ownerId]);

  const cancel = useCallback(async () => {
    const tid = taskIdRef.current;
    cancelRequestedRef.current = true;
    settle();
    setState({ kind: "cancelled", taskId: tid ?? undefined, reason: "user" });
    cbRef.current.onCancelled?.("user");
    if (!tid) return;
    try {
      await apiAiTasks.cancel(tid);
    } catch {
      /* ignore */
    }
  }, [settle]);

  const run = useCallback(
    async (
      input: Pick<
        CreateEditorAITaskInput,
        "type" | "length" | "hint" | "selection" | "cursorOffset"
      >,
    ) => {
      const { workId, chapterId } = cbRef.current;
      if (!workId || !chapterId) {
        const message = "缺少作品 / 章节信息，请刷新页面后重试";
        setState({ kind: "failed", code: "INVALID", message });
        cbRef.current.onFailed?.("INVALID", message);
        return;
      }
      if (!acquireActive(ownerId)) {
        const message = "已有 AI 任务在运行，请等它结束或先取消";
        setState({ kind: "failed", code: "AI_TASK_BUSY", message });
        cbRef.current.onFailed?.("AI_TASK_BUSY", message);
        return;
      }
      // 先关掉旧的
      closeStream();
      taskIdRef.current = null;
      cancelRequestedRef.current = false;
      setState({ kind: "starting" });
      // 写入令牌：发起时的章节身份。SSE 回来时若已经切走，
      // 继续写就会把这一章的 AI 文本插进另一章并被自动保存落库。
      const runChapterId = chapterId;

      try {
        // 优先用调用方传的 cursorOffset / selection；都没传时再 fallback 到 getCursorOffset
        const cursor =
          input.cursorOffset ??
          (input.selection ? undefined : cbRef.current.getCursorOffset?.());
        const res = await apiAiTasks.createEditorTask(workId, {
          type: input.type,
          chapterId,
          cursorOffset: cursor,
          selection: input.selection,
          length: input.length,
          hint: input.hint,
        });
        const tid = res.taskId;
        if (cancelRequestedRef.current) {
          // starting 期间用户已点取消：不建流，直接撤销服务端任务
          settle();
          try {
            await apiAiTasks.cancel(tid);
          } catch {
            /* ignore */
          }
          return;
        }
        taskIdRef.current = tid;
        setState({ kind: "streaming", taskId: tid, accumulated: 0 });

        const es = new EventSource(ssePathForTask(tid), { withCredentials: false });
        esRef.current = es;
        // 只有"连续"失败才说明链路真的断了；中途收到过事件就重新计数
        let sseErrors = 0;

        const giveUp = (code: string, rawMessage: string) => {
          if (taskIdRef.current !== tid) return;
          settle();
          const message = localize(code, rawMessage);
          setState({ kind: "failed", taskId: tid, code, message });
          cbRef.current.onFailed?.(code, message);
        };

        /** 任何事件都续命；一直没动静说明 worker 那边已经没人管这条任务了 */
        const bumpWatchdog = () => {
          if (watchdogRef.current) clearTimeout(watchdogRef.current);
          watchdogRef.current = setTimeout(() => {
            giveUp("AI_STREAM_TIMEOUT", "task watchdog expired");
          }, WATCHDOG_MS);
        };
        bumpWatchdog();

        /** 章节已切走：这条流的任何写入都会落到别人的正文上 */
        const chapterChanged = () => cbRef.current.chapterId !== runChapterId;
        const abandonForChapterChange = () => {
          settle();
          setState({
            kind: "cancelled",
            taskId: tid,
            reason: "chapter_changed",
          });
          cbRef.current.onCancelled?.("chapter_changed");
        };

        es.addEventListener("task_started", () => {
          bumpWatchdog();
        });

        es.addEventListener("task_progress", (ev) => {
          sseErrors = 0;
          bumpWatchdog();
          if (chapterChanged()) {
            abandonForChapterChange();
            void apiAiTasks.cancel(tid).catch(() => undefined);
            return;
          }
          const data = JSON.parse((ev as MessageEvent).data) as {
            delta: string;
            accumulated: number;
          };
          if (data.delta) cbRef.current.onDelta?.(data.delta);
          setState((s) =>
            s.kind === "streaming"
              ? { ...s, accumulated: data.accumulated }
              : s,
          );
        });

        es.addEventListener("task_succeeded", (ev) => {
          settle();
          if (chapterChanged()) {
            setState({
              kind: "cancelled",
              taskId: tid,
              reason: "chapter_changed",
            });
            cbRef.current.onCancelled?.("chapter_changed");
            return;
          }
          const data = JSON.parse((ev as MessageEvent).data) as {
            output?: unknown;
          };
          setState({ kind: "succeeded", taskId: tid, output: data.output });
          cbRef.current.onSucceeded?.(data.output);
        });

        es.addEventListener("task_failed", (ev) => {
          const data = JSON.parse((ev as MessageEvent).data) as {
            error: { code: string; message: string };
          };
          giveUp(data.error.code, data.error.message);
        });

        es.addEventListener("task_cancelled", () => {
          settle();
          setState({ kind: "cancelled", taskId: tid, reason: "user" });
          cbRef.current.onCancelled?.("user");
        });

        es.onerror = () => {
          // 所有终态分支都会清 taskIdRef 并 closeStream，两个判断合起来
          // 保证只有"仍在进行中的这条流"才会走进放弃逻辑（服务端收尾时的
          // 正常关闭也会触发 onerror，那时应当静默忽略）
          if (esRef.current !== es || taskIdRef.current !== tid) return;
          sseErrors += 1;
          // EventSource 自带重连，第一次报错就放弃等于把这个能力一起扔掉；
          // 但服务端已关流后不主动 close，就会陷入每 3 秒一轮的无限重连
          if (es.readyState !== EventSource.CLOSED && sseErrors < MAX_SSE_ERRORS) {
            return;
          }
          giveUp("SSE_CLOSED", "连接中断，本次生成的内容未能取回，请重试");
        };
      } catch (e) {
        settle();
        const err = e as ApiError;
        const code = err.code ?? "INTERNAL_ERROR";
        const message = formatApiError(e, { fallback: "创建 AI 任务失败，请重试" });
        setState({ kind: "failed", code, message });
        cbRef.current.onFailed?.(code, message);
      }
    },
    [closeStream, settle, ownerId],
  );

  // 卸载时关流并让出全局占用
  useEffect(() => {
    return () => {
      closeStream();
      releaseActive(ownerId);
    };
  }, [closeStream, ownerId]);

  return {
    state,
    run,
    cancel,
    /** 本实例是否有任务在跑 */
    busy: state.kind === "starting" || state.kind === "streaming",
    /** 别的入口（AI 面板 / 续写条 / 卡住面板）正在跑任务 */
    busyElsewhere,
  };
}
