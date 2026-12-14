/**
 * 题材 / 风格在库里存的是代码（xuanhuan / literary），prompt 里必须给模型看中文：
 * 「《xuanhuan》故事五字段」这种文本模型只能猜。未知值（作者自由输入的「古风悬疑」）原样返回。
 * 与前端 ai-novel-studio/src/data/mock.ts 的 genreOptions / styleOptions 保持一致。
 */
export const GENRE_LABELS: Record<string, string> = {
  xuanhuan: "玄幻", xianxia: "仙侠", scifi: "科幻", fantasy: "奇幻",
  urban: "都市", history: "历史", mystery: "悬疑", wuxia: "武侠",
};
export const STYLE_LABELS: Record<string, string> = {
  classic: "经典网文（节奏明快、爽点密集、对话推动）",
  literary: "文学风（意象丰富、心理描写、留白克制）",
  cinematic: "电影感（镜头化、画面感强、动作精炼）",
  humorous: "轻松幽默（段子穿插、台词俏皮、反差制造）",
  epic: "史诗厚重（宏大格局、群像描写、年代感）",
  deep: "深沉内敛（克制冷峻、隐喻穿插、节奏缓）",
};
export function genreLabel(v: string | null | undefined): string | null {
  if (!v) return null;
  return GENRE_LABELS[v.trim()] ?? v;
}
export function styleLabel(v: string | null | undefined): string | null {
  if (!v) return null;
  return STYLE_LABELS[v.trim()] ?? v;
}

/**
 * 慢热类作品：靠悬念、氛围和信息递进推动，而不是打脸爽点。
 * 体检对这类作品不该用爽文的「冲击力 / 情绪爆点」去量每一章——人物反应克制是文风。
 */
export function isSlowBurn(genre: string | null | undefined, style: string | null | undefined): boolean {
  const g = (genre ?? "").trim();
  const st = (style ?? "").trim();
  if (g === "mystery" || g === "history") return true;
  if (st === "literary" || st === "deep") return true;
  return /悬疑|推理|探案|文学|慢热|纯文/.test(`${g} ${st}`);
}
