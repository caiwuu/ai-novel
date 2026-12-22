/**
 * §16.5 LLM_MOCK=1 时使用的固定输出，绕开真实 API 调用。
 * 仅在开发期 e2e / 集成测试时启用，生产用户绝不应启用。
 */
import type { LLMChatRequest, LLMChatResult } from "./llm-client";

const MOCK_TITLES = {
  titles: ["雾落剑歌", "沉骨", "我从坟里爬出来", "明日不再有他", "雪夜烬"],
};

const MOCK_WORLD_SEED = {
  rules: [
    {
      title: "镌名血脉",
      category: "power",
      summary: "凡能在心脏处镌下他人之名者，皆能借其血脉为引催发禁忌技艺。",
      desc: "镌名血脉是失落古族留下的秘术，必须以心头一抹活血换取一名印记。每一刀都会削减寿元三年，但能让使用者短暂使用被镌之名的本族能力。镌名一旦完成不可抹除，被镌之人若死，印记同步消散。",
    },
    {
      title: "三大剧门",
      category: "geo",
      summary:
        "盘踞中原的三家暗杀剧门，行动全靠戏台演义伪装，从无败绩。",
      desc: "三大剧门分别是金台、玉台与离台，互不相让又彼此忌惮。各自掌握一种刺杀流派：金台精于面具替换，玉台善于幻觉投影，离台主修毒戏。三剧门信奉一条铁律：被悬赏者出现，必死。",
    },
    {
      title: "守名禁律",
      category: "rule",
      summary: "凡持有他人真名者必须每年祭名一次，否则被名字反噬。",
      desc: "守名禁律由古族订立。任何获得他人真名的人，每年立春必须于无人之地高呼对方真名三次，否则名字会反噬持有者，让其逐渐忘记自己的姓氏与面容。江湖上常有失忆者徘徊街市，便是失约之人。",
    },
  ],
};

const MOCK_CHARACTER_SEED = {
  characters: [
    {
      name: "宁殊",
      roleType: "hero",
      intro:
        "失忆少年剑客，醒来时腰间挂着一柄无锋古剑，怀里塞着一张写满陌生名字的旧纸。他不记得自己是谁，但每听到「宁」这个字便会心口剧痛。",
      motivation: "找回真名与身世，弄清是谁亲手镌下他心口那道伤。",
      flaw: "不敢信任任何自称认识他的人，宁可错过真相也不肯先开口",
      appearance: "瘦长身形，左眉上一道蜈蚣形旧疤，右腕缠灰布，眼神疲倦。",
      tags: ["失忆", "无锋剑", "心头伤"],
    },
    {
      name: "燕未央",
      roleType: "villain",
      intro:
        "金台少主，年仅二十二岁便已名列三剧门最年轻的执掌者。手段狠绝，最爱在杀人前摘下面具，让对方看清他的脸。",
      motivation: "夺回被宁殊心口印记困住的真名，恢复自己族人的禁术血脉。",
      flaw: "自负到要让每个对手看清他的脸，总给人留下翻盘的线索",
      appearance: "白衣，金质鬼面，左耳缺一角，笑起来眉眼弯成新月。",
      tags: ["金台少主", "鬼面", "笑面虎"],
    },
    {
      name: "苏桃",
      roleType: "ally",
      intro:
        "走江湖的女说书人，掌握着比官府还全的人名档案。她在街市上发现了宁殊，凭直觉断定他不是凡人，决定一路同行换故事素材。",
      motivation: "搜集失踪者档案，希望找到三年前被一夜抹去的整个村庄。",
      flaw: "为了一个好故事会把同伴推进险境，事后才后悔",
      appearance: "杏色斗篷，腰间一卷竹简，话多但句句留三分。",
      tags: ["说书人", "档案控", "话痨"],
    },
  ],
};

const MOCK_THREE_ACT = {
  act1:
    "宁殊在荒寺中醒来，记忆全失，唯有心口一道古怪印记和一柄无锋剑。他试图拼凑身世时，金台少主燕未央带人追至，鬼面之下毫不留情，一击便破他全部防御。危急之际，路过的女说书人苏桃用一段亦真亦假的戏文将他从死局里拖出生天，并暗示他心口的印记和三剧门的执念深深绑在一起。三人勉强下山躲入村庄，第一夜他试着问出自己究竟是谁，却没有任何一人能答上来，连他自己都不敢相信那个被烧成灰的名字。",
  act2:
    "随着调查深入，宁殊发现自己曾是镌名血脉一脉的最后传人，他的真名与三剧门追杀的核心秘密深深绑在一起。每次接近真相，胸口旧伤都会发作疼到失神，他必须做出选择：使用血脉强大却折寿；或者隐忍，眼睁睁看伙伴受伤。苏桃的村庄档案逐渐浮出水面，她与宁殊的过去原来同根，两人因此彻夜长谈。燕未央数次留情不杀，因为他需要的从来不是宁殊的命，而是让他主动交出真名。压到极点时，宁殊错信燕未央设下的局，伤了苏桃，整支队伍几乎崩盘到不能再起。",
  act3:
    "宁殊在断崖前回到当年灭村的旧地，记忆完整归位，泥土之下还埋着母亲埋藏的玉佩。他选择不交出真名，反而用尽剩余寿元，把燕未央和金台总坛一并镌入心口印记，欲以自焚式同归于尽收场。这招被苏桃临死前的低语所止：「活着才能继续讲故事。」最终决战中，宁殊保住了性命，但永远失去了使用镌名血脉的资格，三大剧门再无复辟之力。荒街尽头，苏桃留下的竹简被风翻开，第一行赫然写着「这一回，他终于记得自己的名字」。",
  act1Title: "荒寺无名",
  act2Title: "镌名孤证",
  act3Title: "活着的回声",
};

const MOCK_CHAPTER1 = {
  summary:
    "雨夜荒寺，少年自一柄无锋剑下醒来，胸口一道发烫的镌名旧伤把记忆全数烧成灰。他唯一记得的，是三个不该忘的字——「我是谁？」",
};

const MOCK_CHAPTER_SUMMARY = {
  summary:
    "宁殊带着仅存的半截镌名印记潜入金台执法堂，逼燕未央交出母亲玉佩。两人言谈拉锯，他第一次说出自己想活下去的理由，却在临走时听见檐角铜铃响起——那是约定中的死亡讯号。",
};

const MOCK_CHAPTER_DIGEST = {
  digest:
    "本章场景设置在金台执法堂深处，暗夜灯火将宁殊的剑影拉得颀长。他主动潜入是因前几章揭示的母亲玉佩线索，目的明确：换情报，不杀人。两人交锋以言语为主，气氛由试探转为对峙，再因一句关于父亲死讯的旧闻而急转直下。冲突激化到燕未央拔金面具时，宁殊却选择放下剑，用首次承认想活的方式逼对方让步。情绪转折落在燕未央罕见的犹豫，与他金台少主身份产生冲突。章末铜铃响起，正是金台暗杀令的旧讯号，意味着第三方杀手已被惊动，留下章末钩子。",
  scenes: [
    "金台执法堂偏厅，宁殊潜入对峙",
    "燕未央拔下金面具，旧闻被揭",
    "檐角铜铃响起，杀机临近",
  ],
  beats: [
    { type: "plant", desc: "铜铃声成为后续刺杀线伏笔" },
    { type: "turn", desc: "宁殊首次说出想活，立场转向" },
    { type: "climax", desc: "燕未央拔面具，旧仇真相曝光" },
  ],
};

// ============================================================================
// M4 体检 mock 输出
// ============================================================================

const MOCK_CHAPTER_CHECK = {
  conflictScore: 7,
  excitementCount: 2,
  goalDelivered: "partial",
  pacingLabel: "冲突",
  issues: [
    {
      level: "mid",
      category: "dialog_overflow",
      title: "对话占比偏高",
      detail:
        "本章中段燕未央与宁殊的对话连续超过两屏，缺少肢体或场景动作的穿插，节奏感被拖慢。",
      fix: "在对话中段插入一处动作或环境描写，例如铜铃再次响起或烛火被风扑灭。",
    },
  ],
};

const MOCK_CONSISTENCY_ISSUES = {
  issues: [
    {
      level: "mid",
      category: "ooc",
      // 别写成「轻微 / 略有」这类自我打折扣的措辞：analyze-writer 会把它当噪音丢掉，
      // 冒烟测试就拿不到任何 issue（曾因此悄悄少测了「标记已解决」）
      title: "性格转变缺少铺垫",
      detail:
        "角色在第 4 章当众『愿赌服输』、主动揽下责任，与设定卡中的『自卑寡言』相反，此前没有任何触发事件。",
      fix: "在第 3 章末加一段对话或心理铺垫，让性格转变有触发点。",
      chapterRefs: [],
    },
  ],
};

const MOCK_PACING_CHECK = {
  points: [
    { chapter: 1, label: "铺垫", score: 60 },
    { chapter: 2, label: "冲突", score: 75 },
    { chapter: 3, label: "爽点", score: 88 },
  ],
  lows: [],
};

const MOCK_CORE_CHECK = {
  score: 82,
  drifted: [],
};

interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

const MOCK_SENTENCE =
  "夜雨敲打着荒寺的瓦檐，铜铃在风里轻响，他握紧玉佩，终于下定决心推开那扇门。";

/** 按 JSON Schema 生成一份能通过对应 zod 校验的 mock 数据（只覆盖我们 schema 用到的关键字）。 */
function synthFromSchema(s: JsonSchema | undefined, key: string, idx = 0): unknown {
  if (!s) return null;
  if (s.enum?.length) return s.enum[idx % s.enum.length];
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  switch (type) {
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [k, sub] of Object.entries(s.properties ?? {})) out[k] = synthFromSchema(sub, k, idx);
      return out;
    }
    case "array": {
      const n = Math.max(s.minItems ?? 0, Math.min(s.maxItems ?? 3, 3));
      return Array.from({ length: n }, (_, i) => synthFromSchema(s.items, key, i));
    }
    case "integer":
    case "number": {
      const lo = s.minimum ?? 0;
      const hi = s.maximum ?? lo + 10;
      return Math.round(lo + (hi - lo) * 0.6);
    }
    case "boolean":
      return idx % 2 === 0;
    case "string":
    default: {
      // 手写的 json_schema 只镜像了 zod 的 minLength，没镜像 max（zod 常有 name ≤ 20 / role ≤ 40）。
      // 有的连 minLength 也没写。所以取一个落在所有 zod 区间里的长度：正文类 50 字、名字类 6 字。
      const min = s.minLength ?? 0;
      const short = /name|title|anchor|label|tag|kind|role|direction|location|storytime|emotion|stage/i.test(key);
      const target = Math.max(min, short ? 6 : 50);
      const max = s.maxLength ?? target;
      let text = `${idx + 1}·${MOCK_SENTENCE}`;
      while (text.length < target) text += MOCK_SENTENCE;
      return text.slice(0, Math.min(target, max));
    }
  }
}

function mockBy(req: LLMChatRequest): LLMChatResult {
  // 根据 system prompt 关键字判断要返回哪一份 mock
  const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
  let payload: object;
  if (sys.includes("起名大师")) payload = MOCK_TITLES;
  else if (sys.includes("世界观设计师")) payload = MOCK_WORLD_SEED;
  else if (sys.includes("角色卡设计师")) payload = MOCK_CHARACTER_SEED;
  else if (sys.includes("三幕大纲架构师")) payload = MOCK_THREE_ACT;
  else if (sys.includes("网文开场设计师")) payload = MOCK_CHAPTER1; // 注意 inspire_openings 是「网文章节开场设计师」
  else if (sys.includes("章节摘要师")) payload = MOCK_CHAPTER_SUMMARY;
  else if (sys.includes("章节结构分析师")) payload = MOCK_CHAPTER_DIGEST;
  else if (sys.includes("章节体检师")) payload = MOCK_CHAPTER_CHECK;
  else if (sys.includes("角色一致性检查师"))
    payload = {
      ...MOCK_CONSISTENCY_ISSUES,
      arc: { stage: 2, progress: 45, currentEmotion: "强压怒意", recentChange: "第一次为了别人放弃了自己的计划" },
    };
  else if (sys.includes("世界规则一致性检查师")) payload = MOCK_CONSISTENCY_ISSUES;
  else if (sys.includes("节奏分析师")) payload = MOCK_PACING_CHECK;
  else if (sys.includes("作品内核体检师")) payload = MOCK_CORE_CHECK;
  // 改动影响的三步：章梗概 / 推演 / 逐章读
  else if (sys.includes("写一章的梗概")) payload = { brief: "本章梗概（mock）。" };
  else if (sys.includes("请根据全书梗概推演"))
    payload = { gone: ["被改掉的那件事不再成立"], mentions: ["后文转述它的地方"], keep: ["其余照旧"] };
  else if (sys.includes("下面给你小说的其中一章")) {
    const user = req.messages[req.messages.length - 1]?.content ?? "";
    const m = user.slice(user.lastIndexOf("【第")).match(/\[(\d+-\d+)\] (.{1,12})/);
    payload = { impacts: m ? [{ paras: [m[1]], level: "direct", quote: m[2], why: "这里转述了被改掉的那件事（mock）" }] : [] };
  }
  else if (req.responseFormat && req.responseFormat !== "text") {
    // 没有手写样例的 JSON 任务（inspire_* / continue_variants / extract_hooks /
    // suggest_scenes / timeline_check …）按请求自带的 json_schema 合成一份合法数据。
    // 之前这里统一回 { mock: true }，导致 LLM_MOCK=1 时这些功能全部 AI_OUTPUT_INVALID。
    payload = synthFromSchema(req.responseFormat.schema as JsonSchema, "") as object;
  } else payload = { mock: true };

  return {
    content: JSON.stringify(payload),
    promptTokens: 100,
    completionTokens: 200,
    modelUsed: "mock",
    finishReason: "stop",
  };
}

const MOCK_CONTINUE_PARAGRAPH = `他抬手按住了腰间剑。檐角铜铃又响了一声，比方才更急。"该来的躲不过，"宁殊低声说，目光锁住燕未央，"今夜过后，金台是不是还有一位少主，就要看你怎么选了。"`;

const MOCK_CONTINUE_DIALOG = `"你以为我怕死？"燕未央摘下金面具，缓缓开口。\n"我知道你不怕。"宁殊把剑刃缓缓压回鞘里，"我怕的是——你死了，我还是想不起我母亲的脸。"`;

const MOCK_CONTINUE_ACTION = `宁殊一脚踏出，剑光划开桌案上的烛影。三步、两步、一步——他用剑柄抵住燕未央的喉，却没有刺下去。指节轻颤，烛火被剑风扑灭，整个执法堂陷入半明半暗。`;

const MOCK_CONTINUE_PSYCH = `他在心里默念那个名字，每念一次，胸口的旧伤就烫一分。原来痛不是惩罚，是一种确认——确认他还记得，确认他没有把自己丢在那座焚毁的村庄里。`;

const MOCK_CONTINUE_TO_END = `宁殊收回剑，转身向门外走去。每一步都极慢，铜铃的声响盖过他的脚步。燕未央在身后说了什么，他没有回头听清。他只知道——这一夜走出执法堂的人，已经不是潜入时的那一个了。\n窗外开始落雨，巷口的青石板被打得啪啦作响，一如三年前那个夜晚。`;

function mockContinueText(req: LLMChatRequest): string {
  const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
  if (sys.includes("段落续写师")) return MOCK_CONTINUE_PARAGRAPH;
  if (sys.includes("对话续写师")) return MOCK_CONTINUE_DIALOG;
  if (sys.includes("动作续写师")) return MOCK_CONTINUE_ACTION;
  if (sys.includes("心理续写师")) return MOCK_CONTINUE_PSYCH;
  if (sys.includes("章末续写师")) return MOCK_CONTINUE_TO_END;
  return MOCK_CONTINUE_PARAGRAPH;
}

export const mockLLM = {
  async chat(req: LLMChatRequest): Promise<LLMChatResult> {
    // 模拟一点延迟，看 SSE 进度
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 600));
    return mockBy(req);
  },

  /**
   * §17.6 流式 mock：把 mock 文案拆成 ~6-12 字符的小块按 80ms 间隔吐。
   * 用于测前端流式 UI；上游 task_progress 节流（8 字 / 200ms）会再做合并。
   */
  async chatStream(
    req: LLMChatRequest,
    onDelta: (delta: string) => void | Promise<void>,
  ): Promise<LLMChatResult> {
    const text = mockContinueText(req);
    const chunkSize = 6;
    for (let i = 0; i < text.length; i += chunkSize) {
      const piece = text.slice(i, i + chunkSize);
      await onDelta(piece);
      await new Promise((r) => setTimeout(r, 80));
    }
    return {
      content: text,
      promptTokens: 200,
      completionTokens: text.length,
      modelUsed: "mock",
      finishReason: "stop",
    };
  },
};
