import { BadRequestException } from "@nestjs/common";
import { ERROR_CODES, type ProseMirrorDoc, type ProseMirrorNode } from "@ai-novel/shared";

/**
 * 字数模式（D? 暂未敲定，先与 §UserSettings.wordCountMode 对齐）
 * - cjk_strict: 中日韩当字数，其它当词，与 Word/番茄写作主流口径一致
 * - char:       简单按字符数（去空白）
 */
export type WordCountMode = "cjk_strict" | "char";

const CJK_REGEX =
  /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]/g;

const WORD_REGEX = /[A-Za-z0-9]+(?:['_-][A-Za-z0-9]+)*/g;

export function countWords(text: string, mode: WordCountMode = "cjk_strict"): number {
  if (!text) return 0;
  if (mode === "char") {
    return [...text.replace(/\s+/g, "")].length;
  }
  const cjk = (text.match(CJK_REGEX) || []).length;
  const words = (text.match(WORD_REGEX) || []).length;
  return cjk + words;
}

/**
 * 把 ProseMirror JSON 抽成 plainText（章节段落之间换行）。
 * 不依赖 Tiptap 任何运行时；适配未知 mark / 自定义 node。
 */
export function pmToPlainText(doc: ProseMirrorDoc | null | undefined): string {
  if (!doc) return "";
  const lines: string[] = [];
  walkBlocks(doc.content ?? [], lines, []);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function walkBlocks(
  nodes: ProseMirrorNode[],
  out: string[],
  buf: string[],
): void {
  for (const node of nodes) {
    if (!node) continue;
    if (node.type === "text" && typeof node.text === "string") {
      buf.push(node.text);
      continue;
    }
    // 块级节点：先 flush 当前 inline buf
    if (isBlock(node.type)) {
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
    // inline 容器
    if (node.content) walkBlocks(node.content, out, buf);
  }
  if (buf.length) {
    out.push(buf.join(""));
    buf.length = 0;
  }
}

function isBlock(type: string): boolean {
  return [
    "paragraph",
    "heading",
    "blockquote",
    "bulletList",
    "orderedList",
    "listItem",
    "codeBlock",
    "horizontalRule",
  ].includes(type);
}

/**
 * 安全校验：防止前端塞奇怪的根节点 / 体积爆炸。
 * 只做"最外壳"+"节点数量上限"，详细 schema 留给前端 Tiptap 保证。
 */
const MAX_NODE_COUNT = 50_000;

export function validateProseMirrorDoc(doc: unknown): asserts doc is ProseMirrorDoc {
  if (!doc || typeof doc !== "object") {
    throwInvalid("contentJson must be an object");
  }
  const d = doc as Record<string, unknown>;
  if (d.type !== "doc") {
    throwInvalid('contentJson.type must be "doc"');
  }
  if (d.content !== undefined && !Array.isArray(d.content)) {
    throwInvalid("contentJson.content must be an array");
  }
  let count = 0;
  const stack: ProseMirrorNode[] = [...((d.content as ProseMirrorNode[]) ?? [])];
  while (stack.length) {
    const n = stack.pop()!;
    count++;
    if (count > MAX_NODE_COUNT) {
      throwInvalid(`contentJson exceeds ${MAX_NODE_COUNT} nodes`);
    }
    if (!n || typeof n !== "object" || typeof n.type !== "string") {
      throwInvalid("each node must have a string `type`");
    }
    if (Array.isArray(n.content)) stack.push(...n.content);
  }
}

function throwInvalid(message: string): never {
  throw new BadRequestException({
    error: { code: ERROR_CODES.VALIDATION_FAILED, message },
  });
}
