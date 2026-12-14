/**
 * §19.3 6 个 paragraph_rewrite prompt builder。
 *
 * 输入：RewriteContext（选区文本 + 前后文 + 五字段 + 角色 + 规则 + 伏笔）+ 用户 hint
 * 输出：纯文本（流式），长度同选区 ±20%（plant_foreshadow 允许 +1-2 句）
 *
 * 公共规则（所有 6 个 builder 都强调）：
 *   - 不引入新角色 / 新规则 / 新伏笔（plant_foreshadow 例外，且需要给伏笔起名）
 *   - 不破坏角色 flaw / 设定卡
 *   - 保持原 POV / 时态 / 人称
 *   - 仅返回替换后的文本，不要写"以下是改写"之类的解释
 */
import type { PromptBuildResult } from "./types";
import type { RewriteContext } from "../services/rewrite-context";
import { proseGuard, lengthWindow } from "./style-guard";
import { SETTING_DISCIPLINE, buildStoryHeader } from "./context-blocks";

export type RewriteTaskType =
  | "enhance_conflict"
  | "add_excitement"
  | "tune_pacing"
  | "restyle"
  | "plant_foreshadow"
  | "bubble_rewrite";

export interface RewritePromptInput {
  context: RewriteContext;
  hint: string | null;
}

interface RewriteBuilder {
  build(input: RewritePromptInput): PromptBuildResult;
}

// ============================================================================
// 公共片段
// ============================================================================

function commonHeader(ctx: RewriteContext): string {
  return buildStoryHeader(ctx, { withForeshadows: true });
}

function selectionBlock(ctx: RewriteContext): string {
  const tag = ctx.selection.fallbackToParagraph
    ? "（用户未选，自动取光标所在段落）"
    : ctx.selection.fallbackToFullChapter
      ? "（用户未选，对全章操作）"
      : "（用户主动选区）";
  return `=== 前文（仅做上下文，不要修改）===
${ctx.selection.before || "（无）"}

=== 待改写文本 ${tag} ===
${ctx.selection.text}

=== 后文（仅做上下文，不要修改）===
${ctx.selection.after || "（无）"}`;
}

const COMMON_RULES_HEAD = `
【硬性约束】
1. 改写的是"待改写文本"这一段，前文与后文只作参考，一个字都不要动、也不要重复输出。
2. 保留原文的全部事实：谁在场、谁做了什么、结果如何、说了哪些关键信息，一条都不能丢或改。
3. 不要引入新角色、新规则、新地点、新道具；也不要新增具体的数字事实（年龄、年份、人数、距今几年），
   前文、角色卡里没给出的数字一个都不要写——模型编的数字最容易和设定打架（实测把 23 岁的角色写成「那年我五岁」）。
4. 不要破坏角色的动机 / 缺陷 / 弧线（见角色卡）。
5. 保持原 POV / 时态 / 人称不变。
6. 首句要接得住前文最后一句，尾句要能自然滑向后文第一句。
${SETTING_DISCIPLINE}

`;

/** 尾部拼上按本作品引号风格定制的正文红线 */
function commonRules(ctx: RewriteContext): string {
  return `${COMMON_RULES_HEAD}\n${proseGuard(ctx.quoteStyle ?? "curly")}`;
}

/**
 * 等长改写的长度窗口（0.85x - 1.15x）。
 * 走 lengthWindow 而不是写死地板，避免短选区被硬拉成 50-100 字（旧实现的问题：
 * 40 字的选区会被要求写到 100 字，等长改写变成了扩写）。
 */
function lenHint(
  orig: number,
  hint: string | null,
  ratio: { lo: number; hi: number; note: string } = { lo: 0.85, hi: 1.15, note: "等长改写" },
): string {
  const { min, max } = lengthWindow(orig, ratio.lo, ratio.hi);
  const base = `输出长度约 ${min}-${max} 字（原文 ${orig} 字，${ratio.note}）。`;
  return hint ? `${base}\n用户附加要求（优先级最高）：${hint.trim()}` : base;
}

// ============================================================================
// 1) enhance_conflict — 增强冲突
// ============================================================================

export const enhanceConflictBuilder: RewriteBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const system = `你是网文段落改写师，专精"增强冲突"。
任务：把待改写段落的冲突浓度提升一档，但**不改变剧情走向和结局**。

先在心里确认这段的冲突三要素，再动笔：谁跟谁对抗、双方各要什么、输了会失去什么。三者有缺的，就把缺的那个补进去——这通常就是原文平淡的真正原因。

策略（选 1-2 个融进原文，不要全堆上）：
①让对手步步紧逼，把主角的退路一条条堵死；
②加入一句必须当场回答的诘问，让沉默本身成为代价；
③把抽象威胁换成具体的、马上会发生的后果；
④让双方的目标直接互斥——一方得手，另一方必然受损。

⚠ 不算冲突的做法（禁止）：加感叹号、让人物"怒吼""咆哮"、堆砌"杀气""压迫感"、
让某一方突然变强或变蠢。冲突来自处境，不是来自音量。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${selectionBlock(ctx)}

${lenHint(orig, hint, { lo: 1.0, hi: 1.6, note: "可以补一两句动作或台词把对抗落实，但不要扩成新场景" })}
仅输出替换后的文本，不要任何前缀。`;
    return { system, user, responseFormatKind: "text", temperature: 0.6, maxTokens: 1200 };
  },
};

// ============================================================================
// 2) add_excitement — 增加爽点
// ============================================================================

export const addExcitementBuilder: RewriteBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const system = `你是网文段落改写师，专精"增加爽点"。
任务：在待改写段落里植入 1-2 个爽点（装腔被打脸、隐藏实力外露一线、关键反转、压抑后的释放、对手被迫改口）。

爽点的完整结构必须齐全，缺一条就不爽：
1. 压——先让主角处于被轻视 / 被逼迫的位置，哪怕只用半句话；
2. 转——用一个具体动作或一句话完成翻转，翻转的依据必须是前文已有的（身份、伏笔、对方的疏漏），不能凭空开挂；
3. 收——外化反应落地：对手的表情、旁观者的失声、场面的变化。没人看见的爽点等于没发生。

⚠ 禁止：主角无缘无故变强；用旁白直接夸主角（"他的气场镇住了全场"）；
让配角说一堆惊叹台词充数；把爽点建立在把对手写蠢上。
⚠ 禁止提前透支剧情：不能让后文还没发生的事（打开匣子、揭穿身份、真相大白）在这一段里先发生，
也不能新增道具或秘密。改写完，"后文"的第一句必须仍然接得上——如果后文里人物还在争论要不要打开，这里就不能已经打开。
这一段的爽点只能用本段已有的东西做：一句更狠的话、一个让对方失措的动作、一处对方被迫让步。
爽点与主角缺陷形成拉扯（赢了但代价刺痛他）为佳。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${selectionBlock(ctx)}

${lenHint(orig, hint, { lo: 1.0, hi: 1.6, note: "可以补一两句把兑现时刻写实，但不要扩成新场景" })}
仅输出替换后的文本。`;
    return { system, user, responseFormatKind: "text", temperature: 0.7, maxTokens: 1200 };
  },
};

// ============================================================================
// 3) tune_pacing — 调节节奏
// ============================================================================

export const tunePacingBuilder: RewriteBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const dir =
      ctx.chapter.pacingLabel === "铺垫"
        ? "当前章节偏铺垫，节奏要加快：句子砍短、形容词砍掉一半、把状态描写换成动作动词、连续的说明合并成一句。"
        : ctx.chapter.pacingLabel === "舒缓"
          ? "当前章节偏舒缓：先判断这一段该喘气还是该提速，再选一个方向做到底，不要两头都占。"
          : ctx.chapter.pacingLabel === "冲突"
            ? "当前章节偏冲突，节奏要收紧：合并多余对白、用动作代替形容、删掉此刻无人会注意的环境描写。"
            : "节奏方向按上下文判断：紧张场合就收紧（短句 + 动作 + 断行），过渡场合就舒展（补一两句心理或环境），选定一个方向做到底。";
    const system = `你是网文段落改写师，专精"节奏调整"。
${dir}

节奏是句长与信息投放速度的问题，不是内容多少的问题：
- 加快 = 一句一件事、主动语态、去掉修饰、把长句断成两三句；
- 放慢 = 在关键动作前插一个停顿（一个细节、一次呼吸、一件不相干的小事），而不是加一堆形容词。

不允许：①删去任何关键事件或对话要点；②改变剧情走向；③靠增删信息量来"制造"节奏感。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${selectionBlock(ctx)}

${lenHint(orig, hint)}
仅输出替换后的文本。`;
    return { system, user, responseFormatKind: "text", temperature: 0.5, maxTokens: 1200 };
  },
};

// ============================================================================
// 4) restyle — 改写风格
// ============================================================================

export const restyleBuilder: RewriteBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const targetStyle =
      hint?.trim() ||
      ctx.workMeta.style ||
      "更精炼、更有画面感";
    const system = `你是网文段落改写师，专精"风格化"。
目标风格：${targetStyle}
作品整体风格：${ctx.workMeta.style || "未设"}；类型：${ctx.workMeta.genre || "未设"}。

风格是可操作的五件事，请逐项落到这一段上：
1. 句长分布（长句为主 / 短句为主 / 长短交替）
2. 选词层次（书面 / 口语 / 行话 / 方言味）
3. 视角距离（贴着人物写 / 拉远像旁观者）
4. 比喻取材（只能取自这个世界里存在的事物）
5. 标点节奏（多用句号切断，还是用逗号连缀）

保留剧情、对话要点和角色信息完全不变——读者读完新旧两版，知道的事实应当一模一样。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${selectionBlock(ctx)}

${lenHint(orig, null)}
仅输出替换后的文本。`;
    return { system, user, responseFormatKind: "text", temperature: 0.7, maxTokens: 1200 };
  },
};

// ============================================================================
// 5) plant_foreshadow — 埋下伏笔
// ============================================================================

export const plantForeshadowBuilder: RewriteBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const min = Math.max(60, orig);
    const max = orig + 150;
    const focus =
      hint?.trim() ||
      "在段落中『埋』一个未来可回收的细节伏笔（如：一件物品、一句没头没尾的话、一种情绪、一处环境异常）";
    const system = `你是网文段落改写师，专精"埋伏笔"。
${focus}。

合格伏笔的三个标准：
1. 当下自洽——它在此刻有一个无害的、说得通的存在理由，读者不会停下来追问；
2. 日后可指——将来揭晓时能回头对上，不是模糊的气氛暗示；
3. 有附着物——挂在具体的人、物、动作或一句话上，不要写成"他隐隐觉得哪里不对"这类预感。

分寸：只埋 1 个，用 1-2 句带过，不要反复强调，不要让人物对它作出反应或评论。
一旦本段出现"这个细节很重要"的暗示，就算失败。

⚠ 只输出正文。不要输出"伏笔指向：…"之类的说明或标记，任何解释性文字都不要。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${selectionBlock(ctx)}

输出长度约 ${min}-${max} 字（原文 ${orig} 字，可加 1-2 句伏笔）。
仅输出替换后的文本。`;
    return { system, user, responseFormatKind: "text", temperature: 0.7, maxTokens: 1300 };
  },
};

// ============================================================================
// 6) bubble_rewrite — 划词自由改写（必须有 hint）
// ============================================================================

export const bubbleRewriteBuilder: RewriteBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    if (!hint) {
      throw new Error("bubble_rewrite requires hint");
    }
    const system = `你是网文段落改写师。用户选中了一段文字并给出明确指令，请严格按指令重写。

- 用户指令是**唯一目标**：指令没提到的方面（句式、用词、节奏、细节）一律保持原样，不要顺手"优化"。
- 保留剧情走向不变，除非指令明确要求改剧情。
- 指令与上面的角色卡 / 世界规则冲突时，以用户指令为准，但不要额外破坏其它设定。
- 指令含糊时（如"写得好一点"），按最小改动原则理解：优先修语病和重复，不要重写整段。
- 指令要求"内心独白 / 心理"时，必须写出人物此刻**在想什么**（判断、怀疑、回忆、对自己说的话），
  只把"她"换成"我"不算完成指令。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${selectionBlock(ctx)}

【用户改写指令】
${hint.trim()}

${lenHint(orig, null, { lo: 0.8, hi: 2.0, note: "指令要求增加内容（如内心独白、细节）时，长度服从指令" })}
仅输出替换后的文本。`;
    return { system, user, responseFormatKind: "text", temperature: 0.6, maxTokens: 1300 };
  },
};

// ============================================================================
// Registry
// ============================================================================

export const REWRITE_BUILDERS: Record<RewriteTaskType, RewriteBuilder> = {
  enhance_conflict: enhanceConflictBuilder,
  add_excitement: addExcitementBuilder,
  tune_pacing: tunePacingBuilder,
  restyle: restyleBuilder,
  plant_foreshadow: plantForeshadowBuilder,
  bubble_rewrite: bubbleRewriteBuilder,
};
