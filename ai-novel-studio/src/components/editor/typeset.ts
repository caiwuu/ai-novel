/**
 * 粘贴清洗 + 一键排版。
 *
 * 作者常从 Word / 记事本 / 网页 / 别的码字软件把稿子贴进来：
 * 带着字体字号颜色、段与段之间夹空行、每段开头两个全角空格当缩进。
 * 贴进来后要么样式五花八门，要么缩进被算进字数、导出 txt 还多一层空格。
 *
 * - 粘贴：外部来源一律按纯文本处理，一行一段，去空行、去首尾空白（含全角空格）。
 *   编辑器内部复制粘贴（带 data-pm-slice）保持原样。
 * - 一键排版：在文档模型上逐段整理，作为一次事务提交，⌘Z 一次全部撤回。
 */
import type { Editor } from "@tiptap/core";
import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";

/** 段首段尾的空白：半角空格、制表、全角空格、不换行空格、零宽字符 */
const EDGE_WS = /^[\s　 ​﻿]+|[\s　 ​﻿]+$/g;

export function splitPastedText(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(EDGE_WS, ""))
    .filter((l) => l.length > 0);
}

/**
 * editorProps.handlePaste：外部来源按纯文本贴，一行一段。
 * 返回 false 交给默认处理（编辑器内部复制、粘贴图片等）。
 */
export function handleCleanPaste(view: EditorView, event: ClipboardEvent): boolean {
  const data = event.clipboardData;
  if (!data) return false;
  const html = data.getData("text/html");
  // ProseMirror 自己复制出去的内容带 data-pm-slice：保留加粗 / 场景分隔等结构
  if (html && html.includes("data-pm-slice")) return false;
  const text = data.getData("text/plain");
  if (!text) return false;
  const paras = splitPastedText(text);
  if (paras.length === 0) return true; // 全是空白：什么都不贴
  const { state } = view;
  const { schema } = state;
  if (paras.length === 1) {
    view.dispatch(state.tr.insertText(paras[0]).scrollIntoView());
    return true;
  }
  const nodes = paras.map((p) => schema.nodes.paragraph.create(null, schema.text(p)));
  // openStart/openEnd = 1：首段并进光标所在段，末段与光标后的文字接上
  const slice = new Slice(Fragment.from(nodes), 1, 1);
  view.dispatch(state.tr.replaceSelection(slice).scrollIntoView());
  return true;
}

// ---------------------------------------------------------------------------
// 一键排版
// ---------------------------------------------------------------------------

const CJK = "\\u4e00-\\u9fff\\u3400-\\u4dbf";
const HALF_TO_FULL: Record<string, string> = {
  ",": "，",
  ";": "；",
  ":": "：",
  "?": "？",
  "!": "！",
};

export type QuoteStyle = "corner" | "curly";

/** 全章多数派引号：「」多就用直角，“”多就用弯引号 */
export function detectQuoteStyle(doc: PMNode): QuoteStyle {
  const t = doc.textContent;
  const corner = (t.match(/[「」]/g) ?? []).length;
  const curly = (t.match(/[“”]/g) ?? []).length;
  return corner > curly ? "corner" : "curly";
}

/** 对一段文字做标点整理（不含首尾空白处理） */
export function typesetText(s: string, quote: QuoteStyle): string {
  let t = s;
  // 引号先统一：后面的标点规则要能认出「」“”
  if (quote === "corner") {
    t = t.replace(/“/g, "「").replace(/”/g, "」").replace(/‘/g, "『").replace(/’/g, "』");
    let open = true; // 直引号成对：奇数个开、偶数个关
    t = t.replace(/"/g, () => {
      const r = open ? "「" : "」";
      open = !open;
      return r;
    });
  } else {
    t = t.replace(/「/g, "“").replace(/」/g, "”").replace(/『/g, "‘").replace(/』/g, "’");
    let open = true;
    t = t.replace(/"/g, () => {
      const r = open ? "“" : "”";
      open = !open;
      return r;
    });
  }
  // 省略号：... / 。。。/ 单个 … → ……
  t = t.replace(/\.{3,}|。{3,}|…+/g, "……");
  // 破折号：-- / 单个 — → ——
  t = t.replace(/-{2,}|—+/g, "——");
  // 中文之间、中文与全角标点之间的空格
  t = t.replace(new RegExp(`([${CJK}，。！？；：、」』”）])[ \\t\\u3000]+(?=[${CJK}「『“（，。！？；：、」』”）])`, "g"), "$1");
  // 中文后面的半角标点 → 全角
  t = t.replace(new RegExp(`([${CJK}」』”）])\\s*([,;:?!])`, "g"), (_, a: string, p: string) => a + HALF_TO_FULL[p]);
  // 中文后面的句点 → 句号（后面是结尾 / 空白 / 中文 / 引号）
  t = t.replace(new RegExp(`([${CJK}])\\.(?=$|\\s|[${CJK}「『“」』”])`, "g"), "$1。");
  return t;
}

interface TextOp {
  from: number;
  to: number;
  text: string;
  marks: PMNode["marks"];
}

/**
 * 整理全文，返回改动处数；0 表示已经很整齐、没提交事务。
 * 只碰普通段落：标题 / 引用 / 代码块 / 场景分隔不动。
 */
export function typesetDocument(editor: Editor): number {
  const { state } = editor;
  const quote = detectQuoteStyle(state.doc);
  const textOps: TextOp[] = [];
  const emptyParas: Array<{ from: number; to: number }> = [];

  state.doc.descendants((node, pos) => {
    if (node.type.name !== "paragraph") return node.isBlock && !node.isTextblock;
    const children: Array<{ node: PMNode; pos: number }> = [];
    node.forEach((child, offset) => children.push({ node: child, pos: pos + 1 + offset }));
    const hasNonText = children.some((c) => !c.node.isText);
    const textOnly = children.filter((c) => c.node.isText);
    const full = textOnly.map((c) => c.node.text ?? "").join("");
    if (!hasNonText && full.replace(EDGE_WS, "").length === 0) {
      emptyParas.push({ from: pos, to: pos + node.nodeSize });
      return false;
    }
    textOnly.forEach((c, i) => {
      let t = c.node.text ?? "";
      if (i === 0) t = t.replace(/^[\s　 ​﻿]+/, "");
      if (i === textOnly.length - 1) t = t.replace(/[\s　 ​﻿]+$/, "");
      t = typesetText(t, quote);
      if (t !== c.node.text) {
        textOps.push({ from: c.pos, to: c.pos + c.node.nodeSize, text: t, marks: c.node.marks });
      }
    });
    return false;
  });

  // 文档只剩空段时留一段，别把编辑器删成空文档
  const paragraphCount = (() => {
    let n = 0;
    state.doc.forEach((b) => {
      if (b.type.name === "paragraph") n++;
    });
    return n;
  })();
  const deletable = emptyParas.length >= paragraphCount ? emptyParas.slice(1) : emptyParas;

  const changes = textOps.length + deletable.length;
  if (changes === 0) return 0;

  const ops: Array<{ from: number; apply: (tr: import("@tiptap/pm/state").Transaction) => void }> = [
    ...textOps.map((o) => ({
      from: o.from,
      apply: (tr: import("@tiptap/pm/state").Transaction) => {
        if (o.text) tr.replaceWith(o.from, o.to, state.schema.text(o.text, o.marks));
        else tr.delete(o.from, o.to);
      },
    })),
    ...deletable.map((p) => ({
      from: p.from,
      apply: (tr: import("@tiptap/pm/state").Transaction) => tr.delete(p.from, p.to),
    })),
  ];
  // 从后往前改，前面的位置不受影响
  ops.sort((a, b) => b.from - a.from);
  const tr = state.tr;
  ops.forEach((o) => o.apply(tr));
  editor.view.dispatch(tr);
  return changes;
}
