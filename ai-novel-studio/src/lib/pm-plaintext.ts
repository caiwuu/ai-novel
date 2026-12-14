/**
 * 与后端 `apps/api/src/common/prosemirror.ts` 同口径的 plainText 换算。
 *
 * 为什么不能直接用 `doc.textBetween(0, pos, "\n", "")`：
 * worker 取"用户选中的文字"用的是 `Chapter.plainText.slice(from, to)`（rewrite-context.ts），
 * 而 `plainText` 由后端 `pmToPlainText` 生成，它与 textBetween 有三处不等价——
 *   1. 空段落被整段丢弃（textBetween 仍会为它补一个块分隔符）
 *   2. 分隔线 horizontalRule 会多占一个空行（textBetween 一个字符都不产出）
 *   3. 整篇首尾会 trim（首段的全角空格缩进因此被吃掉）
 * 偏移错几位，AI 读到的就是错位的文本窗口，改回来的内容会串行。
 */
import type { Node as PMNode } from "@tiptap/pm/model";

/** 与后端 isBlock() 一字不差 */
const BLOCK_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "codeBlock",
  "horizontalRule",
]);

interface TextRun {
  /** 文本节点前的 ProseMirror 位置 */
  pm: number;
  len: number;
  /** 在 join 后、collapse/trim 前的原始字符串里的起点 */
  raw: number;
}

export interface PlainTextIndex {
  /** 与后端 Chapter.plainText 逐字符一致 */
  text: string;
  /** ProseMirror 位置 → plainText 偏移 */
  offsetAt(pos: number): number;
}

export function buildPlainTextIndex(doc: PMNode): PlainTextIndex {
  // 每个元素是 plainText 的一"行"，行内是带 PM 位置的文本片段
  const lines: Array<Array<{ pm: number; text: string }>> = [];

  const walk = (
    parent: PMNode,
    contentStart: number,
    buf: Array<{ pm: number; text: string }>,
  ) => {
    parent.forEach((child, offset) => {
      const pos = contentStart + offset;
      if (child.isText) {
        buf.push({ pm: pos, text: child.text ?? "" });
        return;
      }
      if (BLOCK_TYPES.has(child.type.name)) {
        if (buf.length) lines.push(buf.splice(0));
        if (child.type.name === "horizontalRule") {
          lines.push([]);
          return;
        }
        walk(child, pos + 1, []);
        return;
      }
      // 行内容器（未知 mark 包裹等）：并入当前行
      if (child.childCount > 0) walk(child, pos + 1, buf);
    });
    if (buf.length) lines.push(buf.splice(0));
  };
  walk(doc, 0, []);

  const raw = lines.map((l) => l.map((r) => r.text).join("")).join("\n");

  const runs: TextRun[] = [];
  let cursor = 0;
  lines.forEach((line, i) => {
    if (i > 0) cursor += 1; // 行分隔符
    for (const r of line) {
      runs.push({ pm: r.pm, len: r.text.length, raw: cursor });
      cursor += r.text.length;
    }
  });

  // 后端还会 collapse 3+ 连续换行、再 trim 首尾，两步都会平移偏移量
  const collapsedRanges: Array<[number, number]> = [];
  const re = /\n{3,}/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    collapsedRanges.push([m.index + 2, m.index + m[0].length]);
  }
  const collapsed = raw.replace(/\n{3,}/g, "\n\n");
  const lead = collapsed.length - collapsed.trimStart().length;
  const tail = collapsed.length - collapsed.trimEnd().length;

  /** 保留下来的第 n 个字符在 raw 里的下标 */
  const rawIndexOfKept = (n: number): number => {
    let kept = 0;
    let ri = 0;
    for (let i = 0; i < raw.length; i++) {
      while (ri < collapsedRanges.length && i >= collapsedRanges[ri][1]) ri++;
      if (ri < collapsedRanges.length && i >= collapsedRanges[ri][0]) continue;
      if (kept === n) return i;
      kept++;
    }
    return raw.length;
  };

  const dropped: Array<[number, number]> = [];
  for (const r of [
    [0, lead > 0 ? rawIndexOfKept(lead) : 0] as [number, number],
    ...collapsedRanges,
    [
      tail > 0 ? rawIndexOfKept(collapsed.length - tail) : raw.length,
      raw.length,
    ] as [number, number],
  ]
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0])) {
    const last = dropped[dropped.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else dropped.push([r[0], r[1]]);
  }

  const text = collapsed.trim();

  const offsetOfRaw = (rawIdx: number): number => {
    let gone = 0;
    for (const [s, e] of dropped) {
      if (s >= rawIdx) break;
      gone += Math.min(e, rawIdx) - s;
    }
    return Math.min(text.length, Math.max(0, rawIdx - gone));
  };

  const offsetAt = (pos: number): number => {
    let last = 0;
    for (const r of runs) {
      if (pos >= r.pm + r.len) {
        last = offsetOfRaw(r.raw + r.len);
        continue;
      }
      if (pos > r.pm) return offsetOfRaw(r.raw + (pos - r.pm));
      // 光标落在两段文本之间（空段落 / 块边界）：按"上一段末尾"算，
      // 与后端把空段落整段丢弃的口径一致
      if (pos === r.pm) return offsetOfRaw(r.raw);
      return last;
    }
    return last;
  };

  return { text, offsetAt };
}

// 与后端 countWords(text, "cjk_strict") 同口径：中日韩按字、拉丁按词，标点不计。
// 本地实时字数曾用"去空白字符数"，比服务端多算 10-15% 的中文标点，
// 每次自动保存回写都会让底部字数当场往下跳一截。
const CJK_REGEX =
  /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]/g;
const WORD_REGEX = /[A-Za-z0-9]+(?:['_-][A-Za-z0-9]+)*/g;

export function countWordsCjkStrict(text: string): number {
  if (!text) return 0;
  return (
    (text.match(CJK_REGEX) || []).length + (text.match(WORD_REGEX) || []).length
  );
}

/**
 * 用户设置里的字数口径（UserSettings.wordCountMode）。
 * 编辑器实时字数要与服务端保存时的口径一致，否则每次保存回写数字都会跳。
 * 由 WriteShell 加载设置时、设置面板修改时写入。
 */
export type WordCountMode = "cjk_strict" | "char";
let liveMode: WordCountMode = "cjk_strict";
export function setLiveWordCountMode(mode: WordCountMode | string | null | undefined) {
  liveMode = mode === "char" ? "char" : "cjk_strict";
}

/** 与后端 countWords(text, mode) 同口径。char = 所有非空白字符（含标点） */
export function countWordsLive(text: string): number {
  if (!text) return 0;
  if (liveMode === "char") return [...text.replace(/\s+/g, "")].length;
  return countWordsCjkStrict(text);
}
