/**
 * §16.6.3 五个 PromptBuilder 实现。
 * 模板基本照搬规范，遇到字段缺失走 [未提供] 占位（§16.6.2）。
 */
import type { OnboardingContext, PromptBuildResult, PromptBuilder } from "./types";
import {
  SCHEMAS,
  type OnboardingTaskType,
} from "./schemas";

const DEFAULT_STYLE = "网文流行风格，节奏明快，重对白和动作描写";

function fivePoints(c: OnboardingContext["core"]): string {
  return [
    `- 主角欲望：${c.desire || "[未提供，请基于一句话故事自行补全]"}`,
    `- 外部阻碍：${c.obstacle || "[未提供，请基于一句话故事自行补全]"}`,
    `- 内心缺陷：${c.flaw || "[未提供，请基于一句话故事自行补全]"}`,
    `- 核心冲突：${c.conflict || "[未提供，请基于一句话故事自行补全]"}`,
    `- 失败代价：${c.cost || "[未提供，请基于一句话故事自行补全]"}`,
  ].join("\n");
}

function tagsLine(tags: string[]): string {
  return tags.length === 0 ? "（无）" : tags.slice(0, 5).join("、");
}

function withSchema(type: OnboardingTaskType, base: Omit<PromptBuildResult, "responseFormatKind" | "jsonSchemaName" | "jsonSchema">): PromptBuildResult {
  const s = SCHEMAS[type];
  return {
    ...base,
    responseFormatKind: "json_schema",
    jsonSchemaName: s.name,
    jsonSchema: s.json,
  };
}

// ===== A. onboard_titles =====================================================
export const titlesBuilder: PromptBuilder = {
  build(ctx) {
    const system = `你是网文起名大师。给定一个故事概念，产出 5 个吸睛的中文标题。

5 个标题必须走 5 条不同的路子（每条一个，不要重复）：
1. 悬念式——抛出一个读者想知道答案的问题或状态
2. 反差式——把两个不该并置的词摆在一起
3. 宣言式——第一人称的态度或狠话
4. 意象式——用一个具体物件或画面凝住全书气质
5. 处境式——一句话点明主角的荒诞或危险处境

硬性要求：
- 每个标题 4-12 字，且必须与本书题材气质相符（都市故事不要起玄幻名，反之亦然）。
- 标题要能让人猜到"这本书大概讲什么、爽在哪"，不要只顾好听而信息为零。
- 用常见字，不用生僻字；不要靠堆砌华丽词藻（"苍穹""诸天""万古""无双"这类词整体回避）。
- 不要出现"之"字堆叠的老模板，不要用已经烂大街的现成书名。

禁止：英文、数字编号、副标题、书名号或引号包围、标点符号。`;

    const user = `故事概念：${ctx.oneLiner}
题材：${ctx.genre || "未指定"}
风格倾向：${ctx.style || DEFAULT_STYLE}
关键标签：${tagsLine(ctx.tags)}
五字段（仅作参考，不要在标题里直接出现这些词）：
${fivePoints(ctx.core)}

仅返回 JSON：{ "titles": ["...", "...", "...", "...", "..."] }`;

    return withSchema("onboard_titles", {
      system,
      user,
      temperature: 0.95,
      maxTokens: 400,
    });
  },
};

// ===== B. onboard_world_seed =================================================
export const worldSeedBuilder: PromptBuilder = {
  build(ctx) {
    const system = `你是世界观设计师。给定一个网文故事概念，产出 3 条最能撑起本书张力的世界规则。

判断一条规则合不合格，只看一件事：**它会不会逼主角做出艰难的选择**。
只是解释世界怎么运转（"修真分九重""大陆分四国"）而不制造两难的，一律不要。

因此每条规则都必须写清三件事：
1. 约束——它禁止或强制了什么；
2. 代价——违反它、或者使用它，要付出什么具体的、不可逆的东西；
3. 缺口——什么条件下可以绕过它。缺口是剧情的入口，没有缺口的规则是死规则。

另外：
- 3 条之间要能互相咬合（一条的缺口正好是另一条的代价），不要三条各说各的。
- 至少有一条要直接卡住主角的核心欲望。
- 不要照搬现成作品的设定（九品修真、学院分院、查克拉、原力这类），换个组合。

3 条至少覆盖 2 个不同 category。category 仅可在以下取值中选：
- power（力量体系，如修炼、能力、血脉）
- race（种族 / 群体）
- geo（地理 / 势力分布）
- rule（社会规则 / 禁忌 / 制度）
- history（历史事件 / 背景）

title 要像作品里的行话（"守名禁律"），不要写成说明书标题（"力量等级体系"）。
每条 desc 30-300 字，summary 10-80 字（summary 是一句能被角色在对话里说出口的话）。`;

    const user = `故事概念：${ctx.oneLiner}
题材：${ctx.genre || "未指定"}
风格倾向：${ctx.style || DEFAULT_STYLE}
关键标签：${tagsLine(ctx.tags)}
五字段：
${fivePoints(ctx.core)}

仅返回 JSON：{ "rules": [{ "title", "category", "summary", "desc" }, ... × 3] }`;

    return withSchema("onboard_world_seed", {
      system,
      user,
      temperature: 0.7,
      // 3 条 × (summary 80 + desc 300) 按 schema 上限约 1300 tokens，1500 太贴边
      maxTokens: 2000,
    });
  },
};

// ===== C. onboard_character_seed =============================================
export const characterSeedBuilder: PromptBuilder = {
  build(ctx) {
    if (!ctx.generatedRules || ctx.generatedRules.length === 0) {
      throw new Error(
        "onboard_character_seed requires generatedRules in context",
      );
    }
    const rules = ctx.generatedRules
      .slice(0, 3)
      .map((r, i) => `${i + 1}. ${r.title}（${r.category}）—— ${r.summary}`)
      .join("\n");

    const system = `你是网文角色卡设计师。基于已确定的世界规则与故事概念，产出 3 张主要角色卡。
要求：1 个主角（roleType="hero"）+ 1 个反派（roleType="villain"）+ 1 个配角（roleType="ally"）。
roleType 必须命中以下三种：hero / villain / ally。

三张卡要构成一个有张力的三角，而不是三份独立简历：
- 三人**想要的东西必须互相冲突**——最好是同一样东西，或者一方的达成必然意味着另一方的失去。
- 反派要有一条自己说得通的道理，读者能理解他为什么这么干；"为恶而恶"直接算失败。
- 反派与主角要有一处相似（出身、执念、手段其中之一），他是主角的另一种可能。
- 配角不是工具人：他有自己的目的，且这个目的迟早会跟主角相撞。
- 至少两个人要被上面的世界规则直接卡住（受它约束，或在钻它的空子）。

字段写法：
- name：2-3 字中文，符合本书题材语感，不用生僻字，三人不押同一个姓。
- intro 20-120 字：身份 + 处境 + 一个具体的反差点。
- motivation 10-80 字：他要什么 + 为什么非要不可（要能推动行动，不能是"想变强"这类空愿望）。
- flaw 6-60 字：会实际拖累他、让他做错事的性格弱点，最好正好卡在他的 motivation 上；不要"太善良""太执着"这种假缺陷。主角的 flaw 要与故事五字段里的「内心缺陷」一致。
- appearance 10-80 字：写 2-3 个可辨识特征，其中一个要和他的经历有关，不要写通用美貌描述。
- tags 不超过 6 个、每个不超过 8 字，写性格与身份关键词，不要写形容词堆砌。`;

    const user = `故事概念：${ctx.oneLiner}
风格倾向：${ctx.style || DEFAULT_STYLE}
五字段：
${fivePoints(ctx.core)}

已确定的世界规则：
${rules}

仅返回 JSON：{ "characters": [{ "name", "roleType", "intro", "motivation", "flaw", "appearance", "tags" }, ... × 3] }`;

    return withSchema("onboard_character_seed", {
      system,
      user,
      temperature: 0.7,
      maxTokens: 1800,
    });
  },
};

// ===== D. onboard_three_act ==================================================
export const threeActBuilder: PromptBuilder = {
  build(ctx) {
    if (!ctx.generatedRules || !ctx.generatedChars) {
      throw new Error(
        "onboard_three_act requires generatedRules + generatedChars",
      );
    }
    const rules = ctx.generatedRules
      .map((r, i) => `${i + 1}. ${r.title} —— ${r.summary}`)
      .join("\n");
    const chars = ctx.generatedChars
      .map((c) => `- ${c.name}（${c.roleType}）：${c.intro}`)
      .join("\n");

    const system = `你是网文三幕大纲架构师。基于故事概念、世界规则、角色阵容，产出三幕骨架。

【篇幅硬约束】act1 / act2 / act3 每一幕 220-400 字，**标点一起计入**。
硬边界：任何一幕低于 180 字或高于 450 字都判失败，请留出余量、不要贴着边写。
三幕篇幅要均衡，不要前两幕铺得很满、第三幕草草收尾——act3 是最容易写短的一幕，特别注意。
输出前逐幕数一遍字数再定稿。

三幕必须串得起来：
- 第一幕（act1）：建立 —— 介绍主角处境，第一次失衡，引入核心冲突。
- 第二幕（act2）：困境深化 —— 主角主动行动但反复受挫，关系被撕裂，缺陷暴露到极限。
- 第三幕（act3）：高潮决战 —— 主角直面缺陷做出选择，付出代价，给出明确终局。

结构硬要求：
- 每一幕都要以一个**不可逆事件**收尾（有人死了、身份暴露了、东西毁了、话说出口收不回），
  让主角回不到上一幕的状态。写完检查：如果这一幕结束后局面还能复原，就是没写到位。
- 三幕之间是因果链，不是时间顺序：第二幕的困境必须由第一幕主角自己的选择造成，
  第三幕的代价必须是第二幕欠下的。不要用"与此同时""数月之后"来推进。
- 主角在每一幕里都要有一次主动选择，且每次都比上一次更难、代价更大。
- 反派要按自己的逻辑同步行动，不能只在需要时出现。

重点写"主角会主动选择什么、付出什么代价"，不要只描述世界发生了什么。
不要写成"他踏上了修炼之路，实力不断提升"这种进度条式概括——写具体的事件和抉择。

同时为每一幕产出一个 4-12 字的「卷标题」（actNTitle），将直接作为分卷名展示给读者：
- 标题要紧扣本幕戏剧重心，不写"第一幕 / 上卷 / 序章"这类无信息词
- 风格与故事题材一致，可以化用一句话故事里的关键意象
- 三个标题之间在节奏 / 字数上保持呼应`;

    const user = `故事概念：${ctx.oneLiner}
五字段：
${fivePoints(ctx.core)}

世界规则：
${rules}

主要角色：
${chars}

仅返回 JSON（六个键都必须有；三段幕文各 220-400 字含标点，三个标题各 4-12 字）：{
  "act1": "...", "act2": "...", "act3": "...",
  "act1Title": "...", "act2Title": "...", "act3Title": "..."
}`;

    return withSchema("onboard_three_act", {
      system,
      user,
      temperature: 0.65,
      maxTokens: 2200,
    });
  },
};

// ===== E. onboard_chapter1_outline ===========================================
export const chapter1OutlineBuilder: PromptBuilder = {
  build(ctx) {
    if (!ctx.generatedOutline) {
      throw new Error(
        "onboard_chapter1_outline requires generatedOutline (act1)",
      );
    }
    const charsLine = (ctx.generatedChars ?? [])
      .map((c) => `${c.name}（${c.roleType}）`)
      .join("、");
    const rulesLine = (ctx.generatedRules ?? [])
      .map((r) => r.title)
      .join("、");

    const system = `你是网文开场设计师。基于三幕大纲第一幕，产出"第一章"的核心梗概（40-150 字）。

【范围：只写第一章，不是整个第一幕】第一幕要用十来章才走完；第一章只覆盖它**开头的 1-2 个事件**，
是一章 3000 字左右能写完的量。不要把第一幕后面的调查、转折、揭晓塞进第一章——
那样作者写第一章时 AI 会以为整幕都要在这一章里发生。

第一章只有一个任务：让读者翻到第二章。所以：
1. 【从事情已经发生的那一刻切入】不要从起床、赶路、回忆童年开始，不要先交代背景。
   开篇即冲突或即异常——某件不对劲的事正在发生，主角必须应对。
2. 立刻抛出钩子：主角眼下的麻烦 + 一个当章不解答的悬念。
3. 让主角在本章里做出一个选择并承担后果，不要只是被动经历。
4. 主角的欲望与缺陷通过他的行动体现，不要直白宣告（不要写"他想报仇"，写他做了什么暴露了这一点）。
5. 自然带出至少 1 个角色和 1 条世界规则，用剧情带，不要用旁白解释设定。
6. 写成"发生了什么"的叙述，不要写成"本章将介绍…"的说明。`;

    const user = `故事概念：${ctx.oneLiner}
五字段：
${fivePoints(ctx.core)}

三幕大纲第一幕：
${ctx.generatedOutline.act1}

可用角色：${charsLine || "（无）"}
可用世界规则：${rulesLine || "（无）"}

仅返回 JSON：{ "summary": "..." }`;

    return withSchema("onboard_chapter1_outline", {
      system,
      user,
      temperature: 0.7,
      maxTokens: 800,
    });
  },
};

// ----- registry -----
export const PROMPT_BUILDERS = {
  onboard_titles: titlesBuilder,
  onboard_world_seed: worldSeedBuilder,
  onboard_character_seed: characterSeedBuilder,
  onboard_three_act: threeActBuilder,
  onboard_chapter1_outline: chapter1OutlineBuilder,
} as const satisfies Record<OnboardingTaskType, PromptBuilder>;
