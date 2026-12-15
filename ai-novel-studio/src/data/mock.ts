/**
 * @file 仅保留"创建引导（/works/new）所需的纯展示选项常量"。
 *
 * 历史上这里曾包含整本"星陨之时"假数据（章节 / 人物 / 世界观 / 数据图表 / 7 个示例作品），
 * 已在 V1 demo 化清理时全部移除：
 *   - volumes / chapterContent / characters / worldEntries / works / todayStats / chartData
 *     → 替换为真 API（apiWorks / apiChapters / apiCharacters / apiWorldEntries / apiDashboard）
 *   - CoverIcon 类型保留（WorkCover 组件依赖）
 *
 * 本文件中剩下的全部都是"产品 UI 写死的可选项"，不属于"假数据"。
 */

// ----------------------------------------------------------------------------
// 类型：作品封面图标种类（共 8 类，前端 WorkCover 直接消费）
// ----------------------------------------------------------------------------
export type CoverIcon =
  | "mountain"
  | "volcano"
  | "pagoda"
  | "field"
  | "wave"
  | "frame"
  | "sword"
  | "draft";

// ----------------------------------------------------------------------------
// 创建引导：题材 / 标签 / 风格 选项
// ----------------------------------------------------------------------------
export interface GenreOption {
  id: string;
  name: string;
  emoji: string;
  hint: string;
}

export const genreOptions: GenreOption[] = [
  { id: "xuanhuan", name: "玄幻", emoji: "🐉", hint: "血脉、修炼、九州" },
  { id: "xianxia", name: "仙侠", emoji: "🗡", hint: "渡劫、剑道、名门" },
  { id: "scifi", name: "科幻", emoji: "🚀", hint: "星际、AI、赛博" },
  { id: "fantasy", name: "奇幻", emoji: "🧙", hint: "魔法、龙族、王国" },
  { id: "urban", name: "都市", emoji: "🏙", hint: "职场、悬疑、家庭" },
  { id: "history", name: "历史", emoji: "📜", hint: "穿越、权谋、年代" },
  { id: "mystery", name: "悬疑", emoji: "🔍", hint: "案件、推理、暗线" },
  { id: "wuxia", name: "武侠", emoji: "🥋", hint: "江湖、门派、恩仇" },
];

export const labelPool = [
  "热血",
  "成长",
  "复仇",
  "群像",
  "种田",
  "搞笑",
  "权谋",
  "灵异",
  "重生",
  "穿越",
  "无敌流",
  "争霸",
  "探索",
  "末世",
  "进化",
  "经营",
];

export interface StyleOption {
  id: string;
  name: string;
  desc: string;
}

export const styleOptions: StyleOption[] = [
  { id: "classic", name: "经典网文", desc: "节奏明快、爽点密集、对话推动" },
  { id: "literary", name: "文学风", desc: "意象丰富、心理描写、留白克制" },
  { id: "cinematic", name: "电影感", desc: "镜头化、画面感强、动作精炼" },
  { id: "humorous", name: "轻松幽默", desc: "段子穿插、台词俏皮、反差制造" },
  { id: "epic", name: "史诗厚重", desc: "宏大格局、群像描写、年代感" },
  { id: "deep", name: "深沉内敛", desc: "克制冷峻、隐喻穿插、节奏缓" },
];

export const oneLinerSuggestions = [
  "失去记忆的剑客寻身世真相",
  "末日降临，普通人成为最后的希望",
  "穿越到异界，发现自己是反派大佬",
  "被神明选中的少年，拯救破碎的世界",
  "AI 在 2099 年获得了人类的爱情",
  "三百年前死去的师姐回来了",
  "被流放的皇子带着系统重回京城",
  "海底之城的最后一位守门人",
];
