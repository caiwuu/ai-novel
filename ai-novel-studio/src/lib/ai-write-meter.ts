/**
 * 累计"由 AI 写进正文的字数"。
 *
 * 编辑器底部的「输入速度」原先直接拿 wordCount 的增量算，于是 AI 一次续写 180 字
 * 就报出 278 字/分——作者一个键都没敲。那个数字一旦掺了 AI，就再也不能用来
 * 判断"我今天手速如何"了。
 *
 * 做成模块级计数器而不是 props：插入发生在 streaming-insert 里，
 * 而消费它的速度计算在 Editor 里，中间隔着好几层，为一个统计量拉一条 prop 链不值当。
 * 单例在浏览器里天然只有一份，切章时由 Editor 重新采样基线，不需要复位。
 */
let aiChars = 0;

/** AI 写入 n 个字符（删除时传负数） */
export function noteAiWrite(n: number): void {
  aiChars += n;
}

/** 至今为止 AI 累计写入的字符数，单调用于差分，不要当绝对值用 */
export function aiWrittenChars(): number {
  return aiChars;
}
