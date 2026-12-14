/**
 * §19.4 6 个 polish prompt builder。
 *
 * 与 rewrite 的区别：
 *   - 默认作用于"整章 / 大段"（缺 selection 时取整章），改写量 ≈ 等长（不像 rewrite 可加 1-2 句）
 *   - 强调"不改剧情、不改人物、不改信息密度"，只换"如何呈现"
 *   - polish_compress 是唯一允许字数减少 30-50% 的
 *
 * 6 个 type：
 *   1. polish_full       全方位润色（综合）
 *   2. polish_visual     画面感（视觉细节、动作节拍）
 *   3. polish_compress   收紧（去水）
 *   4. polish_emotion    情绪渗透（角色内心 + 读者代入）
 *   5. polish_ooc        修 OOC（贴角色卡）
 *   6. polish_style      统一作品风格（向 work.style 收敛）
 */
import type { PromptBuildResult } from "./types";
import type { RewriteContext } from "../services/rewrite-context";
import { proseGuard, lengthWindow } from "./style-guard";
import { SETTING_DISCIPLINE, buildStoryHeader } from "./context-blocks";

export type PolishTaskType =
  | "polish_full"
  | "polish_visual"
  | "polish_compress"
  | "polish_emotion"
  | "polish_ooc"
  | "polish_style";

export interface PolishPromptInput {
  context: RewriteContext;
  hint: string | null;
}

interface PolishBuilder {
  build(input: PolishPromptInput): PromptBuildResult;
}

// ============================================================================
// 公共片段
// ============================================================================

function commonHeader(ctx: RewriteContext): string {
  // 润色不该改伏笔布局，所以不渲染伏笔块；其余上下文与 rewrite 共用同一份渲染
  return buildStoryHeader(ctx, { withForeshadows: false });
}

function targetBlock(ctx: RewriteContext): string {
  const tag = ctx.selection.fallbackToFullChapter
    ? "（默认对全章润色）"
    : ctx.selection.fallbackToParagraph
      ? "（用户未选，自动取光标所在段落）"
      : "（用户主动选区）";
  const lead = ctx.selection.before
    ? `=== 前文（仅做上下文，不要修改）===
${ctx.selection.before}

`
    : "";
  const tail = ctx.selection.after
    ? `

=== 后文（仅做上下文，不要修改）===
${ctx.selection.after}`
    : "";
  return `${lead}=== 待润色文本 ${tag} ===
${ctx.selection.text}${tail}`;
}

const COMMON_RULES_HEAD = `
【硬性约束】
1. 润色的是"待润色文本"这一段；前文与后文只作参考，不要改、不要重复输出。
2. 不改变剧情走向；不删任何事件、对话要点、人物决定。
3. 不引入新角色、新规则、新地点、新道具；不新增前文与角色卡里没有的数字事实（年龄、年份、人数）。
4. 不破坏角色的动机 / 缺陷 / 设定卡。
5. 保持原 POV / 时态 / 人称不变。
6. 原文如果挤成一大段，输出时主动按语义拆开。
${SETTING_DISCIPLINE}

`;

/** 尾部拼上按本作品引号风格定制的正文红线 */
function commonRules(ctx: RewriteContext): string {
  return `${COMMON_RULES_HEAD}\n${proseGuard(ctx.quoteStyle ?? "curly")}`;
}

/** 等长润色窗口（0.9x - 1.1x）。 */
function eqLenHint(orig: number): string {
  const { min, max } = lengthWindow(orig, 0.9, 1.1);
  return `输出长度约 ${min}-${max} 字（原文 ${orig} 字，等长润色）。`;
}

/**
 * 扩写型润色长度提示（polish_full 专用）。
 *
 * P3-C1 修复：用户对"全方位润色"的真实期待是"加血肉"——补动作节拍、画面、内心、对话节奏，
 * 因此输出会自然变长 1.5-2.5 倍。原先 ±10% 的 `eqLenHint` 会让 LLM 倾向"换说法"
 * 而不是"加细节"，体感像伪润色。这里给一个 1.5-2.5x 的目标区间，并设硬上限避免跑飞。
 */
function expandLenHint(orig: number): string {
  const min = Math.max(orig + 60, Math.floor(orig * 1.5));
  const max = Math.max(min + 100, Math.floor(orig * 2.5));
  return `输出长度目标 ${min}-${max} 字（原文 ${orig} 字，预期扩写 1.5-2.5 倍）。这是"补血肉"型润色，请把抽象描述展开为可感知的细节，而不是换种说法。`;
}

/**
 * 微扩长度提示（polish_visual / polish_emotion 用）。
 * 这两类要"加细节"但只针对单一维度（画面 / 情绪），不需要全面血肉化，给 1.0-1.5x。
 */
function mildExpandLenHint(orig: number): string {
  const { min, max } = lengthWindow(orig, 1.0, 1.5);
  return `输出长度约 ${min}-${max} 字（原文 ${orig} 字，允许在维度内适度扩展）。`;
}

// ============================================================================
// 1) polish_full — 全方位润色
// ============================================================================

export const polishFullBuilder: PolishBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const system = `你是网文润色师，做"全方位润色 / 扩写型润色"。
核心原则：这是"补血肉"，不是"换说法"。原文偏精简或抽象时，请补出可感知的细节，让段落自然变长 1.5-2.5 倍。

动笔前先判断这段最缺什么（缺画面、缺节奏、缺内心、还是对话裸跑），把力气集中在缺的那一两项上，
而不是每句话都均匀加料——后者会让段落变肿而不是变好。

聚焦五件事（按优先级，不必每条都做满）：
1. 画面化：把"她很慌"这类抽象描述展开为具体动作 / 微表情 / 环境细节（如"指尖在膝上轻轻颤了一下"）
2. 节奏：长短句搭配，关键节点切短句；段落里加 1-2 个停顿或动作节拍
3. 信息密度：每段都要带"新信息"——人物动机的微调、关系的暗示、环境的伏笔
4. 对话：保留全部对话主体，加上动作 / 神态 / 心理穿插（不要让对话裸跑）
5. 情绪：在关键转折处给读者一个进入角色内心的入口

⚠ 严禁：
- 把对话直接删掉换成叙述
- 改变剧情走向 / 角色立场 / 关键事实
- 偷懒只换同义词
- 用形容词和成语堆出来的"文采"充数（"美轮美奂""惊心动魄""波涛汹涌"）
- 补充的细节与人物此刻的处境无关（危急关头不要花两句写窗外的花）

作品风格：${ctx.workMeta.style || "未设"}；类型：${ctx.workMeta.genre || "未设"}。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${targetBlock(ctx)}

${expandLenHint(orig)}${hint ? "\n用户额外要求：" + hint.trim() : ""}
仅输出润色后的文本。`;
    return {
      system,
      user,
      responseFormatKind: "text",
      temperature: 0.55,
      maxTokens: 6000,
    };
  },
};

// ============================================================================
// 2) polish_visual — 画面感
// ============================================================================

export const polishVisualBuilder: PolishBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const system = `你是网文润色师，专精"画面感"。
把抽象表述换成"读者能看见 / 听见 / 闻到"的细节：
- 抽象情绪 → 微表情 / 小动作 / 身体反应
- 模糊环境 → 1-2 个具体感官（光影、声音、温度、气味）
- 抽象动作 → 分解为 2-3 个动作节拍

关键原则：细节要从**视角人物此刻真正会注意到的东西**里选。
一个人在逃命时不会看见屋檐的雕花，但会听见自己的喘气和脚下打滑的碎石。
选错了注意力对象，细节越多越假。

其它分寸：
- 每段最多加 1-2 处感官，不要五感齐上；
- 优先用名词和动词造画面，而不是形容词；
- 增加细节会让段落自然变长，但不要把对话改成纯叙述。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${targetBlock(ctx)}

${mildExpandLenHint(orig)}${hint ? "\n用户额外要求：" + hint.trim() : ""}
仅输出润色后的文本。`;
    return {
      system,
      user,
      responseFormatKind: "text",
      temperature: 0.6,
      maxTokens: 5000,
    };
  },
};

// ============================================================================
// 3) polish_compress — 收紧 / 去水
// ============================================================================

export const polishCompressBuilder: PolishBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const targetMin = Math.max(60, Math.floor(orig * 0.5));
    const targetMax = Math.max(targetMin + 30, Math.floor(orig * 0.7));
    const system = `你是网文润色师，专精"收紧"。
任务：把待润色文本压缩到原文 50-70%，不丢任何关键信息（剧情、对话要点、角色情绪转折）。
重点删：
- 重复表达（"他很生气，气得不得了"）
- 不必要的形容词副词
- 描述性铺陈（人物外貌、环境，除非剧情必需）
- 多余的"他想 / 他觉得 / 他知道"
但保留：
- 所有动作动词
- 所有对话主体（可压短，但不要删除）
- 关键的情绪转折和动机
- 所有专有名词与数字（人名、地名、时间、数量）

压缩优先顺序：先删重复表达，再删修饰词，再合并同类句，最后才考虑精简描写。
⚠ 压缩不等于概述：不要把两句对话变成"两人交谈了几句"，不要把一场动作变成"他很快解决了对手"。
读完压缩版，读者知道的事实必须与原文完全一致。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${targetBlock(ctx)}

输出长度严格控制在 ${targetMin}-${targetMax} 字（原文 ${orig} 字）。${hint ? "\n用户额外要求：" + hint.trim() : ""}
仅输出润色后的文本。`;
    return {
      system,
      user,
      responseFormatKind: "text",
      temperature: 0.4,
      maxTokens: 4000,
    };
  },
};

// ============================================================================
// 4) polish_emotion — 情绪渗透
// ============================================================================

export const polishEmotionBuilder: PolishBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const system = `你是网文润色师，专精"情绪渗透"。
让读者"感到"角色的情绪，而不是被告知。手法：
- 用身体反应代替情绪词（"她攥紧裙角，指节发白"代替"她很紧张"）
- 用环境呼应情绪（雨声 / 钟摆 / 灯光）
- 在关键节点插入半句内心独白（不超过两句一段）
- 节奏与情绪同步：紧张时短句，悲伤时长句

情绪要有曲线，不能全程一个强度：这一段里必须能看出情绪是怎么起来的、
在哪一句到顶、之后是压下去还是溢出来。从头到尾都很激动，读者会麻木。
压抑住的情绪通常比爆发出来的更有力——优先写"忍住"的那一刻。

不要：①让所有人都同时情绪化，配角的反应要比主角克制；②同一段塞 2 个以上情绪手法。
增加身体反应 / 环境 / 内心独白会让段落自然变长，正常。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${targetBlock(ctx)}

${mildExpandLenHint(orig)}${hint ? "\n用户额外要求：" + hint.trim() : ""}
仅输出润色后的文本。`;
    return {
      system,
      user,
      responseFormatKind: "text",
      temperature: 0.6,
      maxTokens: 5000,
    };
  },
};

// ============================================================================
// 5) polish_ooc — 修 OOC
// ============================================================================

export const polishOocBuilder: PolishBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    // 完整角色卡（name / roleType / aliases / intro / desire / flaw）与人物关系
    // 现在由 commonHeader 统一渲染，这里不再自己拼一份。
    const system = `你是网文润色师，专精"修 OOC"（Out Of Character）。
任务：检查角色行为 / 对话是否贴合下方角色卡。**重点修以下三类偏离**：
1. 动机错位：角色做的事违背他的"动机/欲望"——改成贴合动机的反应
2. 缺陷消失：本该被缺陷拖累的场合却表现完美——加一处犹豫/失态/算计
3. 口吻塌陷：台词风格与身份不符（如刺客突然圣母腔、市井女子突然文绉绉）——按身份重写措辞
4. 关系错位：说话的分寸与「在场人物关系」不符（对宿敌太亲昵、对师长没大没小、
   把暗线关系说得太明），按关系重调称呼、语气与信息量
修改原则：
- 让台词带上角色的"口吻指纹"（口头禅、措辞习惯、情绪反应模式）
- 不能让角色突然变成圣母 / 智者 / 工具人
- 不要凭空给角色加新性格特征，只调整既有偏离
若角色卡缺信息，就维持原貌，仅微调台词流畅度。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${targetBlock(ctx)}

${eqLenHint(orig)}${hint ? "\n用户额外要求：" + hint.trim() : ""}
**首要任务：把上面 4 类 OOC 偏离修掉**。仅输出润色后的文本。`;
    return {
      system,
      user,
      responseFormatKind: "text",
      temperature: 0.5,
      maxTokens: 4000,
    };
  },
};

// ============================================================================
// 6) polish_style — 风格统一
// ============================================================================

export const polishStyleBuilder: PolishBuilder = {
  build(input): PromptBuildResult {
    const { context: ctx, hint } = input;
    const orig = ctx.selection.text.length;
    const target = hint?.trim() || ctx.workMeta.style || "克制、画面感强、动作驱动";
    const system = `你是网文润色师，专精"风格统一"。
目标风格：${target}
作品定位：${ctx.workMeta.genre || "未设"}

把目标风格拆成可执行的五项，逐项对齐这一段：
1. 句长分布（长句为主 / 短句为主 / 长短交替）
2. 选词层次（书面 / 口语 / 行话 / 方言味），特别注意别让不同人物说同一种腔调
3. 视角距离（贴着人物写，还是拉远像旁观者）
4. 比喻取材（只能取自这个世界里存在的事物；古代背景不出现现代器物与概念）
5. 标点节奏（多用句号切断，还是用逗号连缀）

保留剧情、对话要点和角色信息完全不变，只改"怎么说"，不改"说了什么"。${commonRules(ctx)}`;
    const user = `${commonHeader(ctx)}

${targetBlock(ctx)}

${eqLenHint(orig)}
仅输出润色后的文本。`;
    return {
      system,
      user,
      responseFormatKind: "text",
      temperature: 0.5,
      maxTokens: 4000,
    };
  },
};

export const POLISH_BUILDERS: Record<PolishTaskType, PolishBuilder> = {
  polish_full: polishFullBuilder,
  polish_visual: polishVisualBuilder,
  polish_compress: polishCompressBuilder,
  polish_emotion: polishEmotionBuilder,
  polish_ooc: polishOocBuilder,
  polish_style: polishStyleBuilder,
};
