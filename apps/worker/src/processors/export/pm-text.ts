/**
 * 把 ProseMirror JSON 抽成 plainText / 段落数组 / markdown。
 *
 * 与 apps/api/src/common/prosemirror.ts 的 pmToPlainText 行为一致；
 * worker 不能反向依赖 api 包，独立维护。
 */

interface PMNode {
  type: string;
  text?: string;
  content?: PMNode[];
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

interface PMDoc {
  type: "doc";
  content?: PMNode[];
}

const BLOCKS = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "codeBlock",
  "horizontalRule",
]);

/** 输出整段串好的纯文本，段落之间换行。 */
export function pmToPlainText(doc: PMDoc | null | undefined): string {
  if (!doc) return "";
  const lines: string[] = [];
  walkBlocks(doc.content ?? [], lines, []);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 把每个段落 / 标题分别一行（可用于按段落写 epub / pdf）。 */
export function pmToParagraphs(
  doc: PMDoc | null | undefined,
): Array<{ kind: "paragraph" | "heading" | "blockquote" | "rule"; level?: number; text: string }> {
  if (!doc) return [];
  const out: Array<{
    kind: "paragraph" | "heading" | "blockquote" | "rule";
    level?: number;
    text: string;
  }> = [];

  // 历史数据兼容：早期 LLM 流式插入时把 `\n\n` 写进了 paragraph 内部的 text 节点，
  // 导致 contentJson 里只有 1 个超长 paragraph。导出时按 `\n{2,}` 拆成多段。
  const pushParagraphMaybeSplit = (text: string) => {
    if (!text) {
      out.push({ kind: "paragraph", text: "" });
      return;
    }
    const parts = text.split(/\n{2,}/);
    for (const part of parts) {
      // 单 \n（软换行）也按段拆，对网文更合理；如未来要保留软换行可改成保留
      const lines = part.split(/\n/).map((s) => s.trim()).filter(Boolean);
      for (const line of lines) {
        out.push({ kind: "paragraph", text: line });
      }
    }
  };

  for (const node of doc.content ?? []) {
    if (!node) continue;
    if (node.type === "horizontalRule") {
      out.push({ kind: "rule", text: "" });
      continue;
    }
    if (node.type === "heading") {
      const level = (node.attrs?.level as number) ?? 1;
      out.push({ kind: "heading", level, text: collectText(node) });
      continue;
    }
    if (node.type === "blockquote") {
      out.push({ kind: "blockquote", text: collectText(node) });
      continue;
    }
    if (node.type === "paragraph" || node.type === "codeBlock") {
      pushParagraphMaybeSplit(collectText(node));
      continue;
    }
    if (node.type === "bulletList" || node.type === "orderedList") {
      const ordered = node.type === "orderedList";
      let i = 1;
      for (const li of node.content ?? []) {
        const txt = collectText(li);
        out.push({
          kind: "paragraph",
          text: ordered ? `${i}. ${txt}` : `· ${txt}`,
        });
        i++;
      }
      continue;
    }
    // unknown block，仅取文本
    const t = collectText(node);
    if (t) pushParagraphMaybeSplit(t);
  }
  return out;
}

function collectText(node: PMNode): string {
  if (node.type === "text" && typeof node.text === "string") {
    return node.text;
  }
  return (node.content ?? []).map(collectText).join("");
}

function walkBlocks(nodes: PMNode[], out: string[], buf: string[]): void {
  for (const node of nodes) {
    if (!node) continue;
    if (node.type === "text" && typeof node.text === "string") {
      buf.push(node.text);
      continue;
    }
    if (BLOCKS.has(node.type)) {
      if (buf.length) {
        out.push(buf.join(""));
        buf.length = 0;
      }
      if (node.type === "horizontalRule") {
        out.push("");
        continue;
      }
      const innerBuf: string[] = [];
      walkBlocks(node.content ?? [], out, innerBuf);
      if (innerBuf.length) out.push(innerBuf.join(""));
      continue;
    }
    if (node.content) walkBlocks(node.content, out, buf);
  }
  if (buf.length) {
    out.push(buf.join(""));
    buf.length = 0;
  }
}

/** 简易 ProseMirror → Markdown（段落 / 标题 / 列表 / 引用 / 分隔线）。 */
export function pmToMarkdown(doc: PMDoc | null | undefined): string {
  const paragraphs = pmToParagraphs(doc);
  const out: string[] = [];
  for (const p of paragraphs) {
    if (p.kind === "rule") {
      out.push("\n---\n");
    } else if (p.kind === "heading") {
      out.push(`${"#".repeat(Math.min(6, p.level ?? 1))} ${p.text}`);
    } else if (p.kind === "blockquote") {
      out.push(`> ${p.text.replace(/\n/g, "\n> ")}`);
    } else {
      out.push(p.text);
    }
  }
  return out.join("\n\n").trim();
}

export type { PMDoc, PMNode };
