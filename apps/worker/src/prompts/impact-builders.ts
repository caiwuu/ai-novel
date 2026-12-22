/**
 * 改动影响的三段提示词。
 * 与 experiments/story-model/chapread.mjs 里验证过的 plan 版逐字一致（长篇新题找到 95%）。
 * 改这里等于换了一套没验证过的做法：先在 experiments 里用没见过的题重测，再同步过来。
 */

export const BRIEF_SYSTEM = `为长篇小说写一章的梗概，供以后查“改动一处会影响哪里”。写明：发生了什么、谁对谁说了或隐瞒了什么、谁得知了什么、关键物件和数字、人物的关系与别称。全用真名，不用代词，250 字以内。只返回 JSON：{"brief":"…"}`;

export const PLAN_SYSTEM = `作者想改动长篇小说的一处内容。请根据全书梗概推演：改动之后，哪些原有的事实不再成立？后文会在哪些情形下再提到或依赖这些事实（包括代称、转述、回想、供词、书信、计策的后续）？
只推演由这次改动必然造成的，不要假设作者还会改别的；不受影响的内容要明确写成“照旧”，以免误伤。
只返回 JSON：{"gone":["不再成立的事实"],"mentions":["后文可能怎样提到它"],"keep":["容易误判、其实照旧的内容"]}`;

export const CHAPTER_SYSTEM = `作者想改动小说的一处内容。下面给你小说的其中一章，请找出**这一章里**哪些段落会因此受影响。
- direct：原文明写的内容与改动后的事实矛盾，必须跟着改。例如人物引用、转述、回想了已经没有发生的事，提到已不存在的物件或关系，或某个情节只有靠原来的内容才能发生。
- indirect：原文仍说得通，但推理基础、动机或铺垫变弱，改不改由作者决定。
要求：
1. 逐段检查，顺带一提的半句话也算，用代称、绰号、转述提到的也算。
2. 不要凑数。大多数章节完全不受影响，这时返回空数组。只是主题相近、同一个人物出场、或只是整个故事的大背景，不算受影响。
3. 改动发生之前的情节，除非原文与改动直接矛盾，不受影响。改动没有提到的内容一律视为照旧。
4. 改动本身所在的段落不用列。几处不同的影响要分开列，不要把连续很多段合成一条。
只返回 JSON：{"impacts":[{"paras":["章-段"],"level":"direct","quote":"该段中不再成立的原话","why":"一句话理由"}]}`;

export interface ImpactPlan {
  gone: string[];
  mentions: string[];
  keep: string[];
}

export const changedText = (ask: string, paras: Array<{ id: string; text: string }>): string =>
  `【改动】${ask}\n\n【被改动的原文】\n${paras.map((p) => `[${p.id}] ${p.text}`).join("\n") || "（设定层面的改动，没有单独的段落）"}`;

export const planText = (p: ImpactPlan): string =>
  `\n\n【推演】\n不再成立：${p.gone.join("；")}\n后文可能这样提到：${p.mentions.join("；")}\n照旧：${p.keep.join("；")}\n（推演只作提醒，以本章原文为准，也要留意推演没想到的）`;

export const chapterText = (n: number, title: string, paras: Array<{ id: string; text: string }>): string =>
  `【第${n}章 ${title}】\n` + paras.map((p) => `[${p.id}] ${p.text}`).join("\n");
