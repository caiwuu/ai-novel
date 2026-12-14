import { genreLabel, styleLabel } from "@ai-novel/shared";
/**
 * §19.5 inspire 上下文：比 rewrite 轻很多，主要给 LLM"作品定位 + 当前章节阶段 + 已有角色"。
 * 不需要选区。
 */
import { getPrisma } from "../db";
import { detectWorkQuoteStyle } from "./quote-style";

export interface InspireContext {
  workTitle: string;
  workMeta: { genre: string | null; style: string | null; tags: string[] };
  workCore: {
    desire: string | null;
    obstacle: string | null;
    flaw: string | null;
    conflict: string | null;
    cost: string | null;
  };
  /** 当前章节（用户正在写哪章） */
  chapter: {
    number: number;
    title: string;
    goal: string | null;
    pacingLabel: string | null;
    /** 章节已写的 plainText 末尾 300 字（用于"现在卡住了"等场景） */
    tailExcerpt: string;
  };
  /**
   * 已存在的主要角色（避免撞名；desire 让候选能挂到既有动机上）。
   * intro 必须带：只给名字时真实模型会把男角色写成"她"、把新反派写成与现有角色同一个职位
   * （实测生成「王府长史陆秉烛」，而裴九娘就是王府长史）。
   */
  characters: Array<{ name: string; roleType: string; desire: string | null; intro: string | null }>;
  /** 全书引号风格（「」或“”），灵感候选里的对话要跟着它，否则插入正文就混排 */
  quoteStyle?: "corner" | "curly";
  /**
   * 世界规则与未回收伏笔。
   * inspire_* 的提示词要求候选「从已有设定里找依据」，不给这两样模型只能现编
   * （实测会凭空造出新门派、新组织）。cap 取小值，inspire 是发散任务不需要全量上下文。
   */
  worldRules: Array<{ title: string; category: string; summary: string | null }>;
  openForeshadows: Array<{ title: string; importance: number }>;
  /** 已有人物关系（含暗线）：新候选要接进这张网，而不是另起一摊 */
  relations: Array<{
    fromName: string;
    toName: string;
    type: string;
    visible: boolean;
  }>;
  /** 总章数 + 当前章序 / 总章数（粗略阶段感知） */
  progress: { current: number; total: number };
}

export async function loadInspireContext(
  chapterId: string,
): Promise<InspireContext> {
  const prisma = getPrisma();
  const chapter = await prisma.chapter.findUnique({
    where: { id: chapterId },
    include: { work: true },
  });
  if (!chapter) throw new Error(`chapter ${chapterId} not found`);

  const [chars, total, rules, fores, rels] = await Promise.all([
    prisma.character.findMany({
      where: { workId: chapter.workId },
      select: { name: true, roleType: true, desire: true, intro: true },
      take: 20,
    }),
    prisma.chapter.count({
      where: { workId: chapter.workId, deletedAt: null },
    }),
    prisma.worldEntry.findMany({
      where: { workId: chapter.workId },
      select: { title: true, category: true, summary: true },
      orderBy: [{ pinned: "desc" }, { createdAt: "asc" }],
      take: 6,
    }),
    prisma.foreshadow.findMany({
      where: { workId: chapter.workId, status: { in: ["planned", "active"] } },
      select: { title: true, importance: true },
      orderBy: [{ importance: "desc" }, { createdAt: "asc" }],
      take: 5,
    }),
    prisma.characterRelation.findMany({
      where: { workId: chapter.workId },
      include: {
        from: { select: { name: true } },
        to: { select: { name: true } },
      },
      take: 12,
    }),
  ]);

  const plain = chapter.plainText ?? "";
  const tailExcerpt = plain.slice(Math.max(0, plain.length - 300));

  const quoteStyle = await detectWorkQuoteStyle(prisma, chapter.workId);

  return {
    quoteStyle: quoteStyle ?? undefined,
    workTitle: chapter.work.title,
    workMeta: {
      genre: genreLabel(chapter.work.genre),
      style: styleLabel(chapter.work.style),
      tags: chapter.work.tags ?? [],
    },
    workCore: {
      desire: chapter.work.coreDesire,
      obstacle: chapter.work.coreObstacle,
      flaw: chapter.work.coreFlaw,
      conflict: chapter.work.coreConflict,
      cost: chapter.work.coreCost,
    },
    chapter: {
      number: chapter.number,
      title: chapter.title,
      goal: chapter.goal,
      pacingLabel: chapter.pacingLabel,
      tailExcerpt,
    },
    characters: chars,
    worldRules: rules,
    openForeshadows: fores,
    relations: rels.map((r) => ({
      fromName: r.from.name,
      toName: r.to.name,
      type: r.type,
      visible: r.visible,
    })),
    progress: {
      current: chapter.number,
      total,
    },
  };
}
