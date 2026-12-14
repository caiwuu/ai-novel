/**
 * 流式插入文本到 Tiptap 编辑器，正确处理 \n / \n\n。
 *
 * 背景：
 * - LLM 流式 delta 是纯字符串，里面用 `\n\n` 分段。
 * - Tiptap 的 `editor.commands.insertContent("a\n\nb")` 会把 `\n\n` 当作普通文本插入，
 *   并不会建立新段落。所以需要手动把 `\n+` 解析成"段落分隔"指令。
 *
 * 难点：
 * - delta 是分批的，`\n\n` 可能跨批次（前一批末尾 `xxx\n`，下一批开头 `\n+yyy`）。
 *   所以需要一个状态机，缓存 trailing 的 `\n` 数量。
 * - 插入点必须锚定在一个具体位置并跟着文档变化平移，不能每次都用"当前选区"：
 *   流式期间用户点一下别处，后续 delta 就会被写到新光标处，一段 AI 文本被劈成两半。
 *
 * 用法：
 *   const inserter = createStreamingInserter(() => editorRef.current);
 *   onRun       = () => inserter.begin();
 *   onDelta     = (delta) => inserter.push(delta);
 *   onSucceeded = () => inserter.flush();
 *   onFailed    = () => inserter.reset();
 */
import type { Editor } from "@tiptap/react";
import type { EditorEvents } from "@tiptap/core";
import { noteAiWrite } from "./ai-write-meter";

export interface StreamingInserter {
  /**
   * 新任务开始：重新锚定插入点，清掉上一次遗留的跨批次状态。
   * asNewParagraph：光标停在一段非空文字的末尾时，先断段再写——
   * 「续写一段」不该把 AI 的话接在作者上一句对话后面。
   */
  begin(opts?: { asNewParagraph?: boolean }): void;
  /** 喂一段流式 delta */
  push(delta: string): void;
  /** 正常结束（处理 trailing 的换行剩余） */
  flush(): void;
  /** 失败 / 取消：只清状态，不动已写入的正文 */
  reset(): void;
  /** 本次流已经写进正文的字符数 */
  inserted(): number;
  /**
   * 本次流写入内容在文档里的范围。用于「丢弃」——
   * 不能靠 undo：流式插入会产生几十个 transaction，⌘Z 撤不干净也撤过头。
   * 结束后仍随文档变化平移，所以作者在别处继续打字不会让它失准。
   */
  range(): { from: number; to: number } | null;
  /** 删掉本次写入的内容。返回是否真的删了 */
  discard(): boolean;
}

export function createStreamingInserter(
  getEditor: () => Editor | null,
): StreamingInserter {
  // 缓存：上一批末尾未消费的 \n 数量（0 / 1 / 2+）
  let pendingNewlines = 0;
  // 插入锚点（ProseMirror 位置）。null = 本次流还没落过笔
  let pos: number | null = null;
  // 本次流的起点。与 pos 一起平移，两者夹出的区间就是"AI 写的这一段"
  let startPos: number | null = null;
  let insertedChars = 0;
  // begin({ asNewParagraph }) 置位，第一批 delta 落笔前判断一次后清掉
  let breakFirst = false;
  let attachedTo: Editor | null = null;
  let detach: (() => void) | null = null;

  // 锚点要跟着文档一起走：自己插入的文本、用户同时敲的字、撤销，
  // 都会平移它。assoc=1 让锚点停在新内容之后，于是下一批 delta 自然接在后面。
  // 起点用 assoc=-1，让它咬住内容之前，不被自己插入的文本推着走。
  const track = (ed: Editor) => {
    if (attachedTo === ed) return;
    detach?.();
    const handler = ({ transaction }: EditorEvents["transaction"]) => {
      if (!transaction.docChanged) return;
      if (pos !== null) pos = transaction.mapping.map(pos, 1);
      if (startPos !== null) startPos = transaction.mapping.map(startPos, -1);
    };
    ed.on("transaction", handler);
    attachedTo = ed;
    detach = () => {
      ed.off("transaction", handler);
      attachedTo = null;
      detach = null;
    };
  };

  const anchor = (ed: Editor): number => {
    if (pos === null) {
      pos = ed.state.selection.from;
      startPos = pos;
    }
    track(ed);
    return pos;
  };

  const insertText = (text: string) => {
    if (!text) return;
    const ed = getEditor();
    if (!ed) return;
    const at = anchor(ed);
    const sel = ed.state.selection;
    // 光标本来就跟着 AI 走时才继续带它；用户挪走了就别把他拽回来
    const followCaret = sel.empty && sel.from === at;
    // 用 tr.insertText 而不是 insertContent(string)：后者会把 delta 当 HTML 解析，
    // AI 输出里的 <未完待续> 这类尖括号文本会被当成标签直接吞掉
    const chain = ed.chain().command(({ tr, dispatch }) => {
      if (dispatch) tr.insertText(text, at);
      return true;
    });
    // 只有光标还跟着 AI 时才滚动；用户挪开去看别处就别每 200ms 把他拽回来
    if (followCaret) chain.setTextSelection(at + text.length).scrollIntoView();
    chain.run();
    insertedChars += text.length;
    // 让「输入速度」把这部分从作者的手速里扣掉
    noteAiWrite(text.length);
  };

  const breakParagraph = () => {
    const ed = getEditor();
    if (!ed) return;
    const at = anchor(ed);
    // splitBlock：在锚点处把当前段落断开，锚点经 mapping 自动落到新段开头
    ed.chain().setTextSelection(at).splitBlock().run();
  };

  // 把"待消费的换行数"应用到编辑器
  const applyPendingNewlines = () => {
    if (pendingNewlines === 0) return;
    // 单换行也当分段：网文场景里基本不会出现行内软换行，
    // LLM 用了我们也不希望保留 hard-break
    breakParagraph();
    pendingNewlines = 0;
  };

  // 只清跨批次的换行状态。
  // pos / startPos 与 transaction 监听都要留着：流结束后作者还可能点「丢弃」，
  // 而且他在别处继续打字时这段区间必须跟着平移，否则删错位置。
  // 这些由 begin() 或 dropRange() 负责收尾。
  const clear = () => {
    pendingNewlines = 0;
  };

  const dropRange = () => {
    pos = null;
    startPos = null;
    detach?.();
  };

  return {
    begin(opts) {
      // 上一次任务失败/取消时若没清干净，残留的 pendingNewlines 会让
      // 这次插入凭空多断一个段落
      clear();
      dropRange();
      insertedChars = 0;
      breakFirst = !!opts?.asNewParagraph;
    },

    push(delta: string) {
      if (!delta) return;
      if (breakFirst && pos === null) {
        breakFirst = false;
        const ed = getEditor();
        const sel = ed?.state.selection;
        if (
          sel &&
          sel.empty &&
          sel.$from.parent.isTextblock &&
          sel.$from.parent.content.size > 0 &&
          sel.$from.parentOffset === sel.$from.parent.content.size
        ) {
          pendingNewlines = Math.max(pendingNewlines, 1);
        }
      }

      let i = 0;
      const n = delta.length;
      let buf = "";

      const flushBuf = () => {
        if (!buf) return;
        // 在写入文本之前，先把累积的换行 apply 出去
        applyPendingNewlines();
        insertText(buf);
        buf = "";
      };

      while (i < n) {
        const ch = delta[i];
        if (ch === "\n") {
          // 先把 buf 落地（带前面 pendingNewlines）
          flushBuf();
          // 再累加这个 \n
          pendingNewlines += 1;
          i += 1;
          continue;
        }
        // 非换行：累积到 buf
        buf += ch;
        i += 1;
      }
      // 末尾的文本写入；末尾的 \n 留在 pendingNewlines 等下一批/flush 处理
      flushBuf();
    },

    flush() {
      // 流结束：trailing 的 \n 不再插段（chunk 末尾留一个空段会很丑）
      clear();
    },

    reset() {
      clear();
    },

    inserted() {
      return insertedChars;
    },

    range() {
      if (startPos === null || pos === null || pos <= startPos) return null;
      return { from: startPos, to: pos };
    },

    discard() {
      const ed = getEditor();
      const r =
        startPos !== null && pos !== null && pos > startPos
          ? { from: startPos, to: pos }
          : null;
      if (!ed || !r) return false;
      // 夹到文档范围内：区间是靠 mapping 平移出来的，
      // 极端情况下（作者把整段连同后文一起删了）可能越界
      const max = ed.state.doc.content.size;
      const from = Math.max(0, Math.min(r.from, max));
      const to = Math.max(from, Math.min(r.to, max));
      if (to <= from) {
        dropRange();
        return false;
      }
      ed.chain().focus().deleteRange({ from, to }).run();
      noteAiWrite(-(to - from));
      dropRange();
      insertedChars = 0;
      return true;
    },
  };
}
