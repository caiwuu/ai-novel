/**
 * 改动影响：作者写下想改什么，系统逐章读原文，列出会受影响的段落。
 * 做法与验证过程见 experiments/story-model/验证报告-第四轮.md。
 */

/** direct = 原文与改动后的事实矛盾，必须改；indirect = 说得通，但依据或铺垫变弱 */
export type ImpactLevel = "direct" | "indirect";
export type ImpactVerdict = "yes" | "no";

export interface ImpactParagraph {
  /** 在本章里的段落序号，从 0 开始（splitParagraphs 口径） */
  index: number;
  text: string;
}

export interface ImpactItem {
  id: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  level: ImpactLevel;
  paragraphs: ImpactParagraph[];
  /** 段落里不再成立的原话；只有确实逐字出现在段落里才保留 */
  quote: string | null;
  why: string;
}

export interface ImpactOutput {
  items: ImpactItem[];
  /** AI 对这次改动的理解：哪些事实不再成立 / 哪些照旧 */
  gone: string[];
  keep: string[];
  chapterCount: number;
  charCount: number;
  /** 多次重试仍没读成的章。必须告诉作者，不能当成“没有影响” */
  failedChapters: Array<{ chapterId: string; chapterNumber: number; chapterTitle: string }>;
  feedback?: ImpactFeedback;
}

export interface ImpactFeedback {
  verdicts: Record<string, ImpactVerdict>;
  /** 作者写下的“系统漏掉了哪里” */
  missed: string;
}

export interface CreateImpactInput {
  ask: string;
  /** 改动发生在哪一章（可不填，例如改一个贯穿全书的设定） */
  chapterId?: string;
  /** 本章里要改的段落序号 */
  paragraphs?: number[];
}

/** AITask.input 的形状 */
export interface ImpactTaskInput {
  workId: string;
  ask: string;
  change: {
    chapterId: string;
    chapterNumber: number;
    chapterTitle: string;
    paragraphs: ImpactParagraph[];
  } | null;
}

export type ImpactStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";

export interface ImpactRunSummary {
  id: string;
  status: ImpactStatus;
  progress: number;
  ask: string;
  change: ImpactTaskInput["change"];
  directCount: number;
  indirectCount: number;
  createdAt: string;
}

export interface ImpactRunDetail extends ImpactRunSummary {
  finishedAt: string | null;
  error: { code: string; message: string } | null;
  output: ImpactOutput | null;
}

export interface UpdateImpactFeedbackInput {
  itemId?: string;
  /** null = 取消标记 */
  verdict?: ImpactVerdict | null;
  missed?: string;
}

/** 正文按换行切段，去掉空段。前后端与 worker 必须用同一个，否则段落序号对不上 */
export function splitParagraphs(plainText: string | null | undefined): string[] {
  return (plainText ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

// ===== 导入旧稿 =================================================================

export interface ManuscriptChapter {
  /** 所属卷名；没有分卷时为空串 */
  volume: string;
  title: string;
  paragraphs: string[];
}

export interface ImportManuscriptInput {
  title: string;
  chapters: ManuscriptChapter[];
}

export interface ImportManuscriptResult {
  workId: string;
  volumeCount: number;
  chapterCount: number;
  wordCount: number;
}

const NUM = "[0-9０-９零〇一二三四五六七八九十百千万两]+";
// 卷名后面必须隔开（空格 / 标点 / 行尾）：“第一部手机响了”是正文，当成卷名会丢字
const VOLUME_RE = new RegExp(`^(第\\s*${NUM}\\s*[卷部集]|卷\\s*${NUM})(?=$|[\\s:：·、.\\-—《【])`);
const CHAPTER_RE = new RegExp(`^(第\\s*${NUM}\\s*[章回节]|序章|序幕|楔子|引子|尾声|终章|后记|番外(?:篇)?\\s*(?:${NUM})?)`);
/** 标题后面直接跟文字（没有空格或标点隔开）时，要更严，免得把“第三回他来的时候……”当标题 */
function isHeading(line: string, m: RegExpMatchArray): boolean {
  const rest = line.slice(m[0].length);
  if (!rest) return true;
  if (/^[\s:：·・、.\-—《【（(]/.test(rest)) return line.length <= 60 && !/[。；]$/.test(rest);
  // 序章 / 尾声这类词后面直接跟字，多半是正文里的一句话
  if (!m[0].startsWith("第")) return false;
  return line.length <= 30 && !/[。；，,"”」…]/.test(rest);
}

/** 把整本 TXT 按“第X卷 / 第X章”切开。认不出任何章标题时整本作为一章返回 */
export function splitManuscript(raw: string): ManuscriptChapter[] {
  const lines = raw.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/).map((l) => l.replace(/^[\s\u3000]+|[\s\u3000]+$/g, ""));
  const out: ManuscriptChapter[] = [];
  let volume = "";
  let cur: ManuscriptChapter | null = null;
  const front: string[] = [];
  for (const full of lines) {
    if (!full) continue;
    let line = full;
    const v = line.match(VOLUME_RE);
    if (v && line.length <= 60 && !/[。；，]/.test(line)) {
      // “第一卷 风起 第一章 雨夜” 写在同一行
      const at = line.search(new RegExp(`第\\s*${NUM}\\s*[章回节]`));
      volume = (at > 0 ? line.slice(0, at) : line).trim();
      cur = null;
      if (at <= 0) continue;
      line = line.slice(at);
    }
    const c = line.match(CHAPTER_RE);
    if (c && isHeading(line, c)) {
      cur = { volume, title: line.slice(0, 60), paragraphs: [] };
      out.push(cur);
      continue;
    }
    if (cur) cur.paragraphs.push(line);
    else front.push(line);
  }
  // 目录页会让每个标题先空着出现一遍：丢掉没有正文的章
  const chapters = out.filter((c) => c.paragraphs.length > 0);
  if (!chapters.length) return front.length ? [{ volume: "", title: "正文", paragraphs: front }] : [];
  // 第一章之前的文字（书名、简介、题记）单独留着，不能悄悄丢掉
  if (front.length) chapters.unshift({ volume: chapters[0].volume, title: "卷首", paragraphs: front });
  return chapters;
}

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
/** “一百零八” / “一〇八” / “108” → 108；认不出返回 null */
function parseNumber(raw: string): number | null {
  const s = raw.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  if (/^\d+$/.test(s)) return Number(s);
  if (![...s].some((c) => c in UNITS || c === "万")) {
    return [...s].every((c) => c in DIGITS) ? Number([...s].map((c) => DIGITS[c]).join("")) : null;
  }
  let total = 0, section = 0, digit = 0;
  for (const c of s) {
    if (c in DIGITS) digit = DIGITS[c];
    else if (c in UNITS) { section += (digit || 1) * UNITS[c]; digit = 0; }
    else if (c === "万") { total += (section + digit) * 10_000; section = 0; digit = 0; }
    else return null;
  }
  return total + section + digit;
}

/**
 * 导入时每章的章号。优先沿用标题里写的，作者说“第 8 章”才对得上（卷首、楔子不能把后面都挤错一位）。
 * 标题里的章号不是一路递增（例如每卷从第一章重数）时，按先后从 1 编。
 */
export function manuscriptNumbers(titles: string[]): number[] {
  const re = new RegExp(`^第\\s*(${NUM})\\s*[章回节]`);
  const parsed = titles.map((t) => { const m = t.match(re); return m ? parseNumber(m[1]) : null; });
  const sequential = titles.map((_, i) => i + 1);
  if (parsed.every((n) => n === null)) return sequential;
  const out: number[] = [];
  for (const n of parsed) out.push(n ?? (out.length ? out[out.length - 1] + 1 : 0));
  const ok = out.every((n, i) => n <= 1_000_000 && (i === 0 || n > out[i - 1]));
  return ok ? out : sequential;
}
