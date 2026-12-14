/**
 * 正文类任务（continue_* / rewrite_* / polish_*）共用的文风红线。
 *
 * 拆出来的原因：分段规则原本在 continue / rewrite / polish 三处各抄一份，
 * 改一处漏两处；而"反 AI 腔"这类真正决定成稿质量的约束此前一条都没有。
 *
 * 只有产出**正文**的任务才该引用本文件；分析类（体检 / 摘要 / 一致性）不要引，
 * 那些任务需要的是准确而不是文采。
 */

/** 网文分段：手机阅读场景下，段落密度本身就是可读性的一部分。 */
export const FORMAT_RULES = `【排版】
- 短段为主，每段 1-3 句（≤80 字），段与段之间空一行（双换行）。
- 对话独立成段；动作、叙述、心理也各自成段，不要混挤在一段里。
- 不要写成一整坨连贯长段；网文读者在手机上读，分段必须密。
- 不要用 markdown、序号、星号、小标题。直接输出正文。`;

/**
 * 反 AI 腔。这些词组是当前主流中文模型的高频"露馅点"——
 * 出现一次读者就能闻出机器味，比任何情节问题都劝退。
 * 列举具体词比抽象地说"不要太 AI"有效得多。
 */
export const ANTI_CLICHE_RULES = `【文风红线（违反即视为失败）】
- 禁用这些烂大街的 AI 腔套话：
  「仿佛/似乎」反复连用、「不禁」、「微微一笑」、「嘴角勾起一抹弧度」、「眼中闪过一丝X」、
  「空气仿佛凝固」、「时间仿佛静止」、「心中五味杂陈」、「不由得一愣」、「深吸一口气」、
  「他知道，这一切才刚刚开始」、「命运的齿轮开始转动」、「整个世界都安静了」。
- 禁止用形容词直接宣布情绪（如「他很愤怒」「气氛很紧张」）；用动作、生理反应、物件、环境去承载。
- 禁止在段落结尾加总结句或升华句点题，让事实自己说话。
- 比喻每段最多一个，且要贴合本作品的世界（古代不出现电流、机械，现代不硬套仙侠词）。
- 人物一律用正文里的本名或既有称呼，不要出现「主角」「男主」「那名少年」这类代称。
- 注意：本条里的「」只是为了引用示例，正文中的对话请按上面的标点规则用全角双引号。`;

/**
 * 对话引号风格。中文小说两种都通行，作者选哪种是审美问题，不该由我们规定：
 * 「」直角引号（港台、轻小说、部分网文）与 “”弯引号（大陆出版惯例）。
 *
 * 以前这里写死了弯引号，于是全书用「」的作者每续写一段就多一处混排，
 * 发布前得全文替换。现在按正文实际用法跟随。
 */
export type QuoteStyle = "corner" | "curly";

/** 数一段正文里两种引号谁占优。样本太少时返回 null，交给调用方决定默认值。 */
export function detectQuoteStyle(text: string): QuoteStyle | null {
  const corner = (text.match(/[「『]/g) ?? []).length;
  const curly = (text.match(/[“‘]/g) ?? []).length;
  if (corner === 0 && curly === 0) return null;
  return corner > curly ? "corner" : "curly";
}

/**
 * 中文标点。模型经常混用英文标点或中英夹空格，落到编辑器里很扎眼。
 * 规则里必须写出真正的全角字符本身，用半角引号去示范全角引号等于没说。
 */
export function punctuationRules(style: QuoteStyle = "curly"): string {
  const dialog =
    style === "corner"
      ? `对话用直角引号「像这样」，引号内再嵌引号时用『像这样』。
本作品正文用的就是直角引号，**不要**改用 “” ——混排会让作者发布前得全文替换。`
      : `对话用全角双引号“像这样”，引号内再嵌引号时用单引号‘像这样’。
本作品正文用的就是这种引号，**不要**改用 「」。`;
  return `【标点】全部使用中文全角标点：，。？！：；、
${dialog}
省略号用……（六个点，占两格），破折号用——（两个字符）。
不要出现半角的 , . ? ! " '，不要在中文和数字/英文之间加空格。`;
}

/** @deprecated 用 punctuationRules(style)，保留给还没接风格检测的调用方 */
export const PUNCTUATION_RULES = punctuationRules("curly");

/** 只输出成品，不要任何元信息。三类任务的共同痛点。 */
export const NO_META_RULES = `【输出】只输出正文本身。不要写「以下是续写」「改写后：」「希望对你有帮助」之类的话，
不要解释你做了什么，不要加标题，不要用引号把整段包起来。`;

/** continue / rewrite / polish 共用的完整正文红线。 */
export function proseGuard(style: QuoteStyle = "curly"): string {
  return `${FORMAT_RULES}
${punctuationRules(style)}
${ANTI_CLICHE_RULES}
${NO_META_RULES}`;
}

/** @deprecated 用 proseGuard(style) */
export const PROSE_GUARD = proseGuard("curly");

/**
 * 长度窗口。
 *
 * 原实现对短选区有硬地板（min 50 / max 100），导致 40 字的选区被要求写到
 * 50-100 字——本该等长改写的任务被迫扩写 2 倍以上。这里改成：
 * 地板只在原文极短（不足 30 字）时兜底，其余按比例走。
 */
export function lengthWindow(
  orig: number,
  loRatio: number,
  hiRatio: number,
): { min: number; max: number } {
  // 原文太短（一句话选区）时按比例算出来的区间没有意义，给一个可写的最小盘子
  const floor = orig < 30 ? 30 : 0;
  const min = Math.max(floor, Math.round(orig * loRatio));
  const max = Math.max(min + Math.max(20, Math.round(orig * 0.2)), Math.round(orig * hiRatio));
  return { min, max };
}
