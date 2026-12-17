/**
 * §17.6.1 段落级 continue_* prompt builder。
 *
 * 5 个 type 共享 ChapterPromptContext + 上下文摘要 / 角色 / 规则 / 伏笔。
 * 输出**纯文本**，不强 JSON 约束（流式更顺，也更符合"续写"语义）。
 *
 * 命中 system 关键字 → mock.ts 也按关键字派发 mock 文案。
 */
import { z } from "zod";
import type { PromptBuilder, PromptBuildResult } from "./types";
import type { WriteContextDTO } from "@ai-novel/shared";
import { proseGuard } from "./style-guard";

export interface ContinuePromptContext {
  context: WriteContextDTO;
  length: "short" | "normal" | "long"; // 80 / 200 / 400 字
  hint?: string | null;
}

const LENGTH_BUDGET: Record<ContinuePromptContext["length"], number> = {
  short: 80,
  normal: 200,
  long: 400,
};

/**
 * P2-B1 §17.6.1 maxTokens 按 length 收紧，硬阻止"几乎无视长度"。
 *  中文 1 字 ≈ 1.3 tokens（DeepSeek 中文 tokenizer 偏厚）；再留 1.3× 弹性
 *  作为安全边际（即上限 ≈ 1.7 倍预算）。
 *  short 80 字 → 180 tokens；normal 200 字 → 450 tokens；long 400 字 → 900 tokens
 *  （continue_to_end 章末续写比 long 更宽，单独覆盖）
 */
const LENGTH_MAX_TOKENS: Record<ContinuePromptContext["length"], number> = {
  short: 200,
  normal: 500,
  long: 900,
};

function fmtCore(c: WriteContextDTO["core"]): string {
  return [
    c.desire ? `欲望：${c.desire}` : null,
    c.obstacle ? `阻碍：${c.obstacle}` : null,
    c.flaw ? `缺陷：${c.flaw}` : null,
    c.conflict ? `冲突：${c.conflict}` : null,
    c.cost ? `代价：${c.cost}` : null,
  ]
    .filter(Boolean)
    .join("；");
}

/**
 * 角色卡。此前只给 name/roleType/intro，把上下文已经查出来的 desire / flaw 丢了——
 * 而"这个人此刻想要什么、什么毛病会拖住他"恰恰是续写最需要的信息。
 */
function fmtChars(ctx: WriteContextDTO): string {
  const chars = ctx.characters;
  if (chars.length === 0) return "（无）";
  const lines = chars.map((c) => {
    const head = `- ${c.name}（${c.roleType}）：${c.intro || "（无简介）"}`;
    const extra = [
      c.desire ? `动机：${c.desire}` : null,
      c.flaw ? `缺陷：${c.flaw}` : null,
    ].filter(Boolean);
    return extra.length ? `${head}\n    ${extra.join("；")}` : head;
  });
  // 兜底集合 = 正文里没识别到任何角色，给的是全书主要角色。
  // 不说明的话模型会默认这些人都在场，凭空把人写进场。
  if (ctx.charactersFallback) {
    lines.unshift(
      "（以下是全书主要角色，未必在本章出场；只写正文里确实在场的人，不要凭空拉人进场）",
    );
  }
  return lines.join("\n");
}

function fmtRules(ctx: WriteContextDTO): string {
  const rules = ctx.worldRules;
  if (rules.length === 0) return "（无）";
  const lines = rules.map((r) => {
    // 禁忌 = 作者标出来的红线，必须显式标注，不能和普通设定混在一起
    const head = `- ${r.forbidden ? "【禁忌·不可违反】" : ""}${r.title}（${r.category}）：${r.summary || ""}`;
    return r.rules?.length
      ? `${head}\n    条款：${r.rules.join("；")}`
      : head;
  });
  // 同 fmtChars：兜底集合 = 本章正文没提到任何规则，给的是全书置顶规则。
  // 不说明的话模型会以为这些规则此刻正在生效，硬把设定塞进场景。
  if (ctx.worldRulesFallback) {
    lines.unshift(
      "（以下是全书置顶规则，本章未必用到；只在剧情自然需要时才引用，不要为了展示设定而写）",
    );
  }
  return lines.join("\n");
}

function fmtPrev(prev: WriteContextDTO["prevSummaries"]): string {
  if (prev.length === 0) return "（无前文）";
  return prev
    .map(
      (p) =>
        `第${p.number}章 · ${p.title}：${p.summary || "（暂无摘要）"}` +
        // 摘要过期意味着它描述的是旧正文，与其让模型当作事实，不如告诉它别当准绳
        (p.stale ? "（摘要已过期，正文后来改过，仅供参考）" : ""),
    )
    .join("\n");
}

function fmtFores(f: WriteContextDTO["openForeshadows"]): string {
  if (f.length === 0) return "";
  return (
    "\n未回收伏笔（避免与之冲突，可顺势呼应；不要在本段直接揭晓）：\n" +
    f
      .map(
        (x) =>
          `- ${x.title}（重要度 ${x.importance}）${x.description ? "：" + x.description : ""}`,
      )
      .join("\n")
  );
}

/**
 * 人物关系。写小说时"谁欠谁的、谁瞒着谁"直接决定对白怎么写，
 * 此前这块数据（用户在关系图里连的线）完全没有进过 prompt。
 */
function fmtRelations(rels: WriteContextDTO["relations"]): string {
  if (!rels || rels.length === 0) return "";
  const open = rels.filter((r) => r.visible);
  const hidden = rels.filter((r) => !r.visible);
  const line = (r: NonNullable<WriteContextDTO["relations"]>[number]) =>
    `- ${r.fromName} → ${r.toName}：${r.type}${r.note ? "（" + r.note + "）" : ""}`;
  const parts: string[] = ["\n在场人物关系："];
  if (open.length) parts.push(open.map(line).join("\n"));
  if (hidden.length) {
    parts.push(
      "【暗线·读者尚不知情】以下关系只能体现为潜台词、迟疑、回避或言外之意，" +
        "绝对不许在本段挑明、点破或让当事人直说出来：\n" +
        hidden.map(line).join("\n"),
    );
  }
  return parts.join("\n");
}

/** 当前卷 = 主线定位，让 AI 知道这一段要往哪个戏剧目标推。 */
function fmtVolume(v: WriteContextDTO["volume"]): string {
  if (!v) return "";
  const pos = `本章是本卷第 ${v.chapterIndex} 章（本卷共 ${v.chapterCount} 章${
    v.targetChapters ? `，计划 ${v.targetChapters} 章` : ""
  }）`;
  return `\n当前卷（主线定位）：${v.title}
${pos}
${v.description ? `本卷要完成的戏剧任务：${v.description}` : "（本卷未写定位）"}`;
}

/** 上一章 digest：承接场景、地点、人物此刻的状态。 */
function fmtPrevDigest(d: WriteContextDTO["prevChapterDigest"]): string {
  if (!d) return "";
  return `\n上一章（第${d.number}章 · ${d.title}）详细脉络——本章的场景、地点、人物状态要从这里接上：
${d.digest}`;
}

/**
 * 场景轨迹：故事物理上依次走过哪些地方。
 * 作用有二——地点不要瞬移，以及本章别把已经演过的场景再演一遍。
 */
function fmtSceneTrail(trail: WriteContextDTO["recentScenes"]): string {
  if (!trail || trail.length === 0) return "";
  const body = trail
    .map(
      (c) =>
        `- 第${c.number}章${c.isCurrent ? "（本章，已写部分）" : ""}：${c.scenes.join(" → ")}`,
    )
    .join("\n");
  return `\n场景轨迹（故事依次走过的地点与场面，不要凭空瞬移，也不要重复已演过的场景）：
${body}`;
}

/**
 * 本场。这是续写最该盯住的一块——一场戏有固定的地点、在场者和目标，
 * 只给「光标前 800 字」的话，模型不知道自己身处哪一场，容易写着写着换了地方。
 */
function fmtCurrentScene(ctx: WriteContextDTO): string {
  const s = ctx.currentScene;
  if (!s) return "";
  const meta = [
    s.location ? `地点：${s.location}` : null,
    s.storyTime ? `时间：${s.storyTime}` : null,
    s.povName ? `视角：${s.povName}` : null,
    s.goal ? `本场要达成：${s.goal}` : null,
  ].filter(Boolean);
  const head =
    s.total > 1
      ? `\n本场（第 ${s.index} / ${s.total} 场${s.title ? " · " + s.title : ""}）`
      : `\n本场（本章只有一场${s.title ? " · " + s.title : ""}）`;
  return `${head}
${meta.length ? meta.join("｜") + "\n" : ""}${
    ctx.prevSceneTail
      ? `上一场收尾于：${ctx.prevSceneTail}\n`
      : ""
  }本场已写内容：
${s.text || "（本场尚未动笔）"}`;
}

/** 本章已发生的关键节拍：判断高潮过没过、伏笔埋过没有。 */
function fmtBeats(beats: WriteContextDTO["chapterBeats"]): string {
  if (!beats || beats.length === 0) return "";
  const label: Record<string, string> = {
    plant: "埋伏笔",
    resolve: "回收伏笔",
    climax: "本章高潮",
    turn: "决断/翻转",
  };
  return `\n本章已发生的关键节拍（不要重复这些，续写要往后推进）：
${beats.map((b) => `- [${label[b.type] ?? b.type}] ${b.desc}`).join("\n")}`;
}

const MATERIAL_KIND_LABEL: Record<string, string> = {
  scene: "场景",
  prop: "道具",
  dialog: "台词",
};

/** M7.4c：素材库注入 — 仅作笔法/氛围参考，明确禁止照抄 */
function fmtMaterials(ms: WriteContextDTO["materials"]): string {
  if (!ms || ms.length === 0) return "";
  return (
    "\n作者的素材库（仅供笔法与氛围参考，禁止照抄原句；与当前场景无关时忽略）：\n" +
    ms
      .map(
        (m) =>
          `- [${MATERIAL_KIND_LABEL[m.kind] ?? m.kind}] ${m.title}：${m.content}`,
      )
      .join("\n")
  );
}

/**
 * 续写共用红线。除了 style-guard 的通用文风约束，这里补两条只对"续写"成立的：
 *  - 不复述：模型最常见的失败是把 cursorPrefix 的最后一句换个说法再讲一遍
 *  - 不收尾：除 continue_to_end 外，段落级续写擅自把场景收掉会打断作者的节奏
 */
const FORMAT_RULES_TAIL = `【接续】
- 从上文最后一个字的**下一刻**接着写，不要复述、不要改写、不要总结上文已有的句子。
- 不要重新交代已经交代过的背景、身份、动机。
- 保持作者已经建立的人称、时态、视角、语气，不要中途换 POV。

【场景连续性】
- 你写的内容属于上面标出的「本场」：不要换地点、不要跳时间、不要换视角人物。
  这一场要换场了，那是作者的决定，不是你的——留给作者插分隔符。
- 上文提到过的在场者不会无故消失，没提到的人也不会突然出现在场。
- 上文出现过的物件、伤势、天色、声响要保持一致（灯已经灭了就不能还亮着）。
- 本场若已标出「本场要达成」，你写的每一句都应当在朝它推进或制造阻力。

【设定纪律】
- 标了【禁忌·不可违反】的世界规则是硬红线，任何情节都不能突破，也不要写角色"差点"突破它来制造张力。
- 标为【暗线】的人物关系读者尚不知情：只能写成潜台词、迟疑、回避、言外之意，绝不许在本段点破。
- 未回收伏笔可以呼应、可以加深，但不要在本段揭晓答案。`;

/** 正文红线（按本作品的引号风格定制）+ 续写专属接续规则 */
function formatRules(ctx: ContinuePromptContext): string {
  return `${proseGuard(ctx.context.quoteStyle ?? "curly")}\n${FORMAT_RULES_TAIL}`;
}

/** 段落级续写（非章末）额外禁止提前收束场景。 */
const NO_WRAP_UP = `- 这是段内续写，不是章节结尾：不要收束场景、不要让人物散场、不要写「这一夜就这样过去了」这类过渡收尾。`;

/**
 * 篇幅约束。
 *
 * 只把字数写在 user 末尾时，模型会被 system 里一堆"要做到什么"的要求带跑，
 * 实测正文能冲到目标上限的 1.5-2 倍。所以在 system 开头再压一次，
 * 并且明确"写不完就停"——否则模型倾向于把一个完整场景写完而无视上限。
 */
function lengthRule(length: ContinuePromptContext["length"]): string {
  const budget = LENGTH_BUDGET[length];
  return `【篇幅：最重要的硬约束】
本次只写 ${budget - 20} ~ ${budget + 20} 字（含标点），超出上限即判失败。
- 这是一次"接着写一段"，不是把整场戏写完。写到字数就停，哪怕话没说完、动作没做完——停在半路反而更好。
- 空行分段不减免字数要求：宁可少写一两段，也不要超字数。
- 输出前自己数一遍，超了就删到区间内再输出。`;
}

function buildUser(ctx: ContinuePromptContext, kind: string): string {
  const wc = ctx.context;
  const budget = LENGTH_BUDGET[ctx.length];
  // 锚点压成一行：cursorPrefix 里的换行照抄进来会让这句提示被撑成一段，反而不显眼
  const tail = (wc.chapter.cursorPrefix || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-40);
  return `《${wc.workMeta.genre || "网文"}》故事五字段（主线内核）：${fmtCore(wc.core)}
${fmtVolume(wc.volume)}

主要角色：
${fmtChars(wc)}
${fmtRelations(wc.relations)}

世界规则：
${fmtRules(wc)}

前文章节摘要：
${fmtPrev(wc.prevSummaries)}
${fmtPrevDigest(wc.prevChapterDigest)}
${fmtSceneTrail(wc.recentScenes)}
${fmtBeats(wc.chapterBeats)}
${fmtFores(wc.openForeshadows)}${fmtMaterials(wc.materials)}

当前章：第${wc.chapter.number}章 · ${wc.chapter.title}
${
  wc.chapter.goal
    ? `【本章目标——最高优先级，必须紧扣此目标写作】
${wc.chapter.goal}
要求：你写的内容必须直接服务于上述「本章目标」，严禁抛开本章目标自由发挥或硬塞无关人物冲突；上面的全书角色/规则/卷大纲仅作背景参考，本章目标没提到的人不要强行拉进场。
${
  !(wc.chapter.cursorPrefix || "").trim() && !wc.currentScene?.text
    ? "【本章尚未动笔，你写的是开篇第一段】请直接围绕「本章目标」起笔：若目标是交代来历/传说/序幕背景，就用有画面感的故事笔法直接把来历讲清楚；若目标是具体事件，就从第一个事件切入。不要偏题去写无关的猎奇场景。\n"
    : "（注意：「本章目标」是整章要走完的路线，本次只写光标处顺着推进的这一步，不要一口气跳到章尾。）\n"
}`
    : !(wc.chapter.cursorPrefix || "").trim() && !wc.currentScene?.text
      ? "【本章尚未动笔，且未填本章目标】请结合当前卷定位自然开篇，直接切入具体场景。\n"
      : ""
}
${
  // 有 currentScene 时不再单独打印 cursorPrefix：
  // 它会把上一场和本场的文字连着显示，等于把刚划好的场景边界又抹掉；
  // 而且和「本场已写内容」大段重复，白烧 token。衔接点那行已经钉死了落笔位置。
  wc.currentScene?.text
    ? fmtCurrentScene(wc)
    : `\n已写正文（最后 800 字）：\n${wc.chapter.cursorPrefix || "（章节为空，开篇即在此）"}`
}

任务：${kind}
${tail ? `衔接点：上文最后停在「${tail}」，你的第一句必须是它之后发生的事，不能是它的复述或改写。\n` : ""}篇幅：${budget - 20} ~ ${budget + 20} 字，写满就停。${ctx.length === "short" ? "短即点到即止，不要为了充字数加废话。" : ctx.length === "long" ? "长不是水字，每句要推进剧情或刻画。" : "中等密度，节奏均匀。"}
${ctx.hint ? `用户额外提示（优先级高于上面的默认写法）：${ctx.hint}\n` : ""}
现在直接输出续写正文。`;
}

export const continueParagraphBuilder: PromptBuilder<ContinuePromptContext> = {
  build(ctx): PromptBuildResult {
    return {
      system: `你是网文段落续写师。紧扣「本章目标」，在已有正文末尾（或空章开篇）接着往下写，与前文风格、人称、视角保持一致。
如果用户填写了「本章目标」，这是你的第一准则：所有内容必须紧贴本章目标展开，禁止抛开本章目标自由发挥，也禁止把目标里没要求出场的全书角色硬塞进来。
${lengthRule(ctx.length)}
${formatRules(ctx)}
${NO_WRAP_UP}`,
      user: buildUser(ctx, "段落续写：在当前光标处接着写一段，推进剧情或情绪即可"),
      temperature: 0.85,
      maxTokens: LENGTH_MAX_TOKENS[ctx.length],
      responseFormatKind: "text",
    };
  },
};

export const continueDialogBuilder: PromptBuilder<ContinuePromptContext> = {
  build(ctx): PromptBuildResult {
    return {
      system: `你是网文对话续写师。把当前场景写成对话推进，每个人物的口吻必须贴合其角色卡（动机决定他争什么，缺陷决定他哪句话说不出口）。
${lengthRule(ctx.length)}
${formatRules(ctx)}
【对话专项】
- 每个角色的每次发言独立成段（一段一句话或一组短句），不要把多个角色的对白塞进一段。
- 对话要有攻防：每一句都在争取、试探、回避或让步，不要变成轮流播报信息。
- 少用"他说/她问"，多用动作或停顿来标明说话人；同一段里不要重复出现说话动词。
- 至少有一句是"没说出口的"——被打断、说一半、或答非所问。`,
      user: buildUser(
        ctx,
        "对话续写：基于在场角色，写一段你来我往的对话（至少 2-3 个回合），推进情节或揭示信息",
      ),
      temperature: 0.9,
      maxTokens: LENGTH_MAX_TOKENS[ctx.length],
      responseFormatKind: "text",
    };
  },
};

export const continueActionBuilder: PromptBuilder<ContinuePromptContext> = {
  build(ctx): PromptBuildResult {
    return {
      system: `你是网文动作续写师。把当前场景写成干净有力的动作 / 战斗 / 出招，节奏快、短句多。
${lengthRule(ctx.length)}
${formatRules(ctx)}
${NO_WRAP_UP}
【动作专项】
- 一招一段，画面切换就分段；不要一段把整套动作堆完，那样读者会跳过。
- 动作要可视：写身体怎么动、什么东西被碰到、发出什么声音，不要写"他使出了全力"这种没有画面的概括。
- 每个动作都要有回应：命中/落空/被格挡/代价，不能只出招不见结果。
- 保持双方战力与已有世界规则一致，不要临时发明新招式、新法宝、新能力。`,
      user: buildUser(
        ctx,
        "动作续写：写一段连贯的动作（追逐 / 战斗 / 突围 / 强行举措），动作有目的、动作有后果",
      ),
      temperature: 0.8,
      maxTokens: LENGTH_MAX_TOKENS[ctx.length],
      responseFormatKind: "text",
    };
  },
};

export const continuePsychBuilder: PromptBuilder<ContinuePromptContext> = {
  build(ctx): PromptBuildResult {
    return {
      system: `你是网文心理续写师。把当前 POV 角色内心的犹豫 / 权衡 / 转变写出来，避免大段说教。
${lengthRule(ctx.length)}
${formatRules(ctx)}
${NO_WRAP_UP}
【心理专项】
- 内心戏也要分段，每段聚焦一个想法或一次情绪转折，不要一气呵成像长篇独白。
- 心理要挂在具体事物上：一个动作、一处环境、一句刚听到的话，不要凭空抒情。
- 想法要有对抗——他想做的和他不敢做的必须同时在场，最后落到一个可执行的决断上。
- 只写这一个角色能知道的事，不要跳进别人脑子里，不要写他不可能掌握的信息。`,
      user: buildUser(
        ctx,
        "心理续写：贴在当前 POV 角色脑内，写一段他/她对当前局面的判断 + 一次明确的内心决断",
      ),
      temperature: 0.75,
      maxTokens: LENGTH_MAX_TOKENS[ctx.length],
      responseFormatKind: "text",
    };
  },
};

const TO_END_LENGTH_BUDGET: Record<ContinuePromptContext["length"], [number, number]> = {
  short: [260, 420],
  normal: [500, 780],
  long: [850, 1300],
};

const TO_END_MAX_TOKENS: Record<ContinuePromptContext["length"], number> = {
  short: 900,
  normal: 1600,
  long: 2600,
};

const TO_END_RULES_TAIL = `【接续】
- 从上文最后一个字的**下一刻**接着写，不要复述、不要改写、不要总结上文已有的句子。
- 不要重新交代已经交代过的背景、身份、动机。
- 保持作者已经建立的人称、时态、视角、语气，不要中途换 POV。

【场景与转场】
- 优先围绕「本章目标」推进：如果剩余目标在当前地点就能完成，留在当前场景把戏演透；如果剩余目标明确需要换地点或推进时间，允许用干净简洁的动作/空行自然过渡，不要生硬瞬移。
- 上文出现过的在场者、物件、伤势、天色、声响要保持一致。

【设定纪律】
- 标了【禁忌·不可违反】的世界规则是硬红线，任何情节都不能突破。
- 标为【暗线】的人物关系读者尚不知情：只能写成潜台词、迟疑、回避、言外之意，绝不许点破。
- 未回收伏笔可以呼应、可以加深，但不要在本章草率揭晓全书谜底（除非本章目标明确要求揭晓）。`;

function buildToEndUser(ctx: ContinuePromptContext): string {
  const wc = ctx.context;
  const [minW, maxW] = TO_END_LENGTH_BUDGET[ctx.length];
  const tail = (wc.chapter.cursorPrefix || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-40);
  const hasGoal = Boolean(wc.chapter.goal && wc.chapter.goal.trim());
  const isEmpty = !(wc.chapter.cursorPrefix || "").trim() && !wc.currentScene?.text;

  const goalBlock = hasGoal
    ? `【本章目标——最高优先级，必须对照完成】
${wc.chapter.goal!.trim()}
执行要求：
1. 先仔细核对下方「本章已写正文」，区分本章目标里哪些节点已经发生、哪些尚未完成；
2. 已经写过的情节绝对不要重复；
3. **尚未完成的目标节点必须按逻辑顺序完整演出来**，紧扣目标推进，严禁丢开本章目标自由发挥跑偏到无关支线，也不要把本章目标没要求出场的全书角色硬塞进来；
4. 若本章目标是交代来历/传说/序幕（如序章），就用有画面感、有故事性的笔法把来历讲清楚；
5. 全部本章目标落地后，自然收束本章并在最后一句留一个紧扣本章结果的具体钩子。`
    : `【本章目标】暂未填写。请紧扣「当前卷定位」与已写正文，把当前冲突推向明确落点并留钩子收尾。`;

  const currentSceneMeta = wc.currentScene
    ? [
        wc.currentScene.title ? `当前场：${wc.currentScene.title}` : null,
        wc.currentScene.location ? `地点：${wc.currentScene.location}` : null,
        wc.currentScene.storyTime ? `时间：${wc.currentScene.storyTime}` : null,
        wc.currentScene.povName ? `视角：${wc.currentScene.povName}` : null,
        wc.currentScene.goal ? `本场小目标：${wc.currentScene.goal}` : null,
      ]
        .filter(Boolean)
        .join("｜")
    : "";

  return `《${wc.workMeta.genre || "网文"}》故事五字段（主线内核）：${fmtCore(wc.core)}
${fmtVolume(wc.volume)}

主要角色：
${fmtChars(wc)}
${fmtRelations(wc.relations)}

世界规则：
${fmtRules(wc)}

前文章节摘要：
${fmtPrev(wc.prevSummaries)}
${fmtPrevDigest(wc.prevChapterDigest)}
${fmtSceneTrail(wc.recentScenes)}
${fmtBeats(wc.chapterBeats)}
${fmtFores(wc.openForeshadows)}${fmtMaterials(wc.materials)}

当前章：第${wc.chapter.number}章 · ${wc.chapter.title}
${goalBlock}
${currentSceneMeta ? `\n${currentSceneMeta}` : ""}
${
  isEmpty
    ? "\n【本章尚未动笔】请直接从本章目标的第一个事件开篇，完整推进至本章结尾并留下钩子。"
    : `\n本章已写正文（用于核对本章目标已完成进度与紧接落笔）：\n${wc.chapter.cursorPrefix}`
}

任务：写到章末——把本章剩余未完成的目标演完并合理收尾，最后一句给出具体钩子，不要总结、不要说教。
${tail ? `衔接点：上文最后停在「${tail}」，你的第一句必须是它之后发生的事，不能复述或改写。\n` : ""}参考篇幅：${minW} ~ ${maxW} 字（优先保证把未完成的本章目标写完整、不仓促烂尾，也不要注水拖沓）。
${ctx.hint ? `用户额外提示（优先级高于默认写法）：${ctx.hint}\n` : ""}
现在直接输出续写至章末的正文。`;
}

export const continueToEndBuilder: PromptBuilder<ContinuePromptContext> = {
  build(ctx): PromptBuildResult {
    const [minW, maxW] = TO_END_LENGTH_BUDGET[ctx.length];
    return {
      system: `你是网文章末收尾师。你的核心职责是：紧扣「本章目标」，对照已写正文把**尚未完成的本章目标节点**顺畅演完，把当前章节完整收尾，并在最后留下一个具体的章末钩子。

【篇幅与完整度】
参考篇幅 ${minW} ~ ${maxW} 字（含标点）。与普通段内续写不同，你必须把本章剩余目标演完并落到完整结尾句，不要停在半路。

${proseGuard(ctx.context.quoteStyle ?? "curly")}
${TO_END_RULES_TAIL}

【章末专项】
- 第一原则是对齐「本章目标」：目标里要求发生的事件、冲突结果、信息揭示或人物抉择必须实实在在写出来，不能自由发挥写成无关剧情。
- 钩子必须是"新出现的具体事物或紧扣本章结果的反转"：一个人推门进来、一件东西不见了、一句打破局面的话，而不是"他预感到危险"这种空洞情绪预告。
- 钩子句独立成段，前后留白，给读者冲击。
- 收尾不是总结：不要回顾本章发生了什么，不要点题，不要给人物一段说教感想。`,
      user: buildToEndUser(ctx),
      temperature: 0.75,
      maxTokens: TO_END_MAX_TOKENS[ctx.length],
      responseFormatKind: "text",
    };
  },
};

export const CONTINUE_BUILDERS = {
  continue_paragraph: continueParagraphBuilder,
  continue_dialog: continueDialogBuilder,
  continue_action: continueActionBuilder,
  continue_psych: continuePsychBuilder,
  continue_to_end: continueToEndBuilder,
} as const;

export type ContinueTaskType = keyof typeof CONTINUE_BUILDERS;

// ===== A.2.2 continue_variants（多版本续写，非流式 JSON）====================

export const ContinueVariantsSchema = z.object({
  variants: z
    .array(
      z.object({
        direction: z.string().min(2).max(20),
        text: z.string().min(60).max(400),
      }),
    )
    .min(3)
    .max(3),
});

export const continueVariantsJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["variants"],
  properties: {
    variants: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["direction", "text"],
        properties: {
          direction: { type: "string", minLength: 2, maxLength: 20 },
          text: { type: "string", minLength: 60, maxLength: 400 },
        },
      },
    },
  },
};

export const continueVariantsBuilder: PromptBuilder<ContinuePromptContext> = {
  build(ctx): PromptBuildResult {
    return {
      system: `你是网文续写师。基于当前正文，给出 3 个**明显不同走向**的下一段候选。
分岔标准（三条各占一个，不许重复）：
1. 升级——当前矛盾直接加压，坏事变更坏
2. 侧击——第三方 / 意外事件横插进来，把注意力扯向别处
3. 内转——外部不动，人物的判断或立场发生翻转

- 判断"是不是真分岔"的办法：如果三段接下来的剧情能合并成同一件事，就是失败。
- direction 用 ≤10 字概括走向（如"父亲摊牌"），不要写成"选项一"。
- text 是可直接插入正文的续写段落，150-250 字，与前文人称 / 时态 / 视角完全一致。
- text 必须以完整的句子收尾（句号、问号、叹号或收引号），不要停在冒号、逗号或半句话上。
- text 必须接着上文最后一刻往下写，不要复述上文。

${proseGuard(ctx.context.quoteStyle ?? "curly")}
仅返回 JSON。`,
      user: `${buildUser(ctx, "多版本续写：给出 3 个不同走向的下一段")}

仅返回 JSON：{ "variants": [{ "direction": "...", "text": "..." }] }`,
      temperature: 0.95,
      maxTokens: 1400,
      responseFormatKind: "json_schema",
      jsonSchemaName: "ContinueVariants",
      jsonSchema: continueVariantsJsonSchema,
    };
  },
};
