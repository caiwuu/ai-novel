/**
 * 章节显示名。
 *
 * 章标题里往往已经带了章号——"第二十三章 · 走廊尽头"是导入稿和 AI 生成标题的常见写法。
 * 前端再拼一次 `第{number}章 · ` 就成了「第23章 · 第二十三章 · 走廊尽头」，
 * 而且两个章号还可能对不上（number 是稳定章号，标题里的是作者写死的）。
 *
 * 所以展示前先把标题自带的章号前缀摘掉，只留真正的标题。
 */

/** 阿拉伯数字与中文数字都要认；后面允许跟 · 、: - 空格等分隔符 */
const LEADING_CHAPTER_NO =
  /^\s*第\s*[0-9０-９零〇一二三四五六七八九十百千两]+\s*[章回节]\s*[·・:：\-—、.]*\s*/;

/** 去掉标题自带的"第N章"前缀。整个标题就是章号时（"第26章"）原样返回 */
export function chapterTitleBody(title: string): string {
  const body = title.replace(LEADING_CHAPTER_NO, "").trim();
  return body || title.trim();
}

/**
 * 拼「第N章 · 标题」。标题为空时只给章号——空标题的章在侧栏本来就显示成"第26章"，
 * 这里保持一致，不要出现末尾挂着一个孤零零的分隔符。
 */
export function chapterLabel(
  number: number,
  title: string | null | undefined,
  opts: { maxTitle?: number } = {},
): string {
  const head = `第${number}章`;
  let body = chapterTitleBody(title ?? "");
  if (!body || body === head) return head;
  // 导入稿的卷首 / 楔子编为 0，显示「第0章」反而让人困惑
  if (number === 0) return body;
  if (opts.maxTitle && body.length > opts.maxTitle) {
    body = body.slice(0, opts.maxTitle) + "…";
  }
  return `${head} · ${body}`;
}
