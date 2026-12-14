import { genreLabel, styleLabel } from "@ai-novel/shared";
/**
 * §19.2 paragraph_rewrite / polish 选区上下文加载器。
 *
 * 输入：chapterId + 可选 selection {from, to}（plainText 偏移）
 * 输出：选区文本 + 前后各 200 字 + 五字段 + 涉及角色 + 涉及规则 + chapter goal / pacingLabel
 *
 * 缺 selection 的兜底规则（D24）：
 *   - rewrite_*：取光标所在段落（找最近的 \n\n 边界）
 *   - polish_full / polish_visual / polish_compress / polish_emotion / polish_ooc / polish_style：
 *       默认整章（仍取整段 plainText，截到 SELECTION_MAX_CHARS）
 *
 * 这里只负责"装载"，不区分 rewrite vs polish；调用方决定要不要用 selection。
 */
import { getPrisma } from "../db";
import { detectWorkQuoteStyle } from "./quote-style";

const SELECTION_MAX = 5000;
const NEIGHBOR_CHARS = 200;

export interface RewriteContext {
  /** 正文实际使用的对话引号风格，见 style-guard.detectQuoteStyle */
  quoteStyle?: "corner" | "curly";
  workTitle: string;
  chapter: {
    id: string;
    number: number;
    title: string;
    goal: string | null;
    pacingLabel: string | null;
    style: string | null;
  };
  workCore: {
    desire: string | null;
    obstacle: string | null;
    flaw: string | null;
    conflict: string | null;
    cost: string | null;
  };
  workMeta: {
    genre: string | null;
    style: string | null;
    tags: string[];
  };
  selection: {
    text: string;        // 选区文本（已截到 SELECTION_MAX）
    before: string;      // 前 200 字
    after: string;       // 后 200 字
    /** 是否兜底取的段落（不是用户主动选区） */
    fallbackToParagraph: boolean;
    /** 是否兜底取的全章（polish 用） */
    fallbackToFullChapter: boolean;
  };
  characters: Array<{
    name: string;
    roleType: string;
    intro: string | null;
    desire: string | null;
    flaw: string | null;
    aliases: string[];
  }>;
  worldRules: Array<{
    title: string;
    summary: string | null;
    forbidden: boolean;
    rules: string[];
  }>;
  openForeshadows: Array<{
    title: string;
    importance: number;
    description: string | null;
  }>;
  /** 在场角色之间的关系（含暗线）；改写对白时最需要这块 */
  relations: Array<{
    fromName: string;
    toName: string;
    type: string;
    visible: boolean;
    note: string | null;
  }>;
  /** 当前卷 = 主线定位 */
  volume: {
    title: string;
    description: string | null;
    chapterIndex: number;
    chapterCount: number;
  } | null;
}

export async function loadRewriteContext(
  chapterId: string,
  opts: {
    selection?: { from: number; to: number } | null;
    /** 缺 selection 时的兜底策略 */
    fallback: "paragraph" | "fullChapter";
  },
): Promise<RewriteContext> {
  const prisma = getPrisma();
  const chapter = await prisma.chapter.findUnique({
    where: { id: chapterId },
    include: { work: true },
  });
  if (!chapter) throw new Error(`chapter ${chapterId} not found`);
  const plain = chapter.plainText ?? "";
  const workQuoteStyle = await detectWorkQuoteStyle(prisma, chapter.workId);

  // 1) 解析 selection
  let from = opts.selection?.from ?? 0;
  let to = opts.selection?.to ?? 0;
  let fallbackToParagraph = false;
  let fallbackToFullChapter = false;

  if (!opts.selection || to <= from) {
    if (opts.fallback === "fullChapter") {
      from = 0;
      to = Math.min(plain.length, SELECTION_MAX);
      fallbackToFullChapter = true;
    } else {
      // paragraph 兜底：取光标所在段落（or 末尾段落）
      const cursor = opts.selection?.from ?? plain.length;
      const pStart = lastIndexBefore(plain, cursor, "\n\n");
      const pEnd = nextIndexAfter(plain, cursor, "\n\n");
      from = pStart;
      to = pEnd;
      fallbackToParagraph = true;
    }
  }

  // 2) 截 SELECTION_MAX
  if (to - from > SELECTION_MAX) {
    to = from + SELECTION_MAX;
  }
  const selectionText = plain.slice(from, to);
  const before = plain.slice(Math.max(0, from - NEIGHBOR_CHARS), from);
  const after = plain.slice(to, Math.min(plain.length, to + NEIGHBOR_CHARS));

  // 3) 关联实体
  const [appearances, ruleLinks, openFores, volume] = await Promise.all([
    prisma.characterAppearance.findMany({
      where: { chapterId },
      include: { character: true },
      orderBy: { count: "desc" },
      take: 6,
    }),
    prisma.worldEntryChapter.findMany({
      where: { chapterId },
      include: { entry: true },
      take: 6,
    }),
    prisma.foreshadow.findMany({
      where: {
        workId: chapter.workId,
        status: { in: ["planned", "active"] },
      },
      orderBy: { importance: "desc" },
      take: 5,
      select: { title: true, importance: true, description: true },
    }),
    prisma.volume.findFirst({
      where: { id: chapter.volumeId, deletedAt: null },
      select: { id: true, title: true, description: true },
    }),
  ]);

  // 在场角色之间的关系（含暗线）——改写对白时最吃这块信息
  const charIds = appearances.map((a) => a.character.id);
  const [relations, volChapterCount, volBefore] = await Promise.all([
    charIds.length >= 2
      ? prisma.characterRelation.findMany({
          where: {
            workId: chapter.workId,
            fromId: { in: charIds },
            toId: { in: charIds },
          },
          include: {
            from: { select: { name: true } },
            to: { select: { name: true } },
          },
          take: 12,
        })
      : Promise.resolve([]),
    volume
      ? prisma.chapter.count({ where: { volumeId: volume.id, deletedAt: null } })
      : Promise.resolve(0),
    volume
      ? prisma.chapter.count({
          where: {
            volumeId: volume.id,
            deletedAt: null,
            order: { lt: chapter.order },
          },
        })
      : Promise.resolve(0),
  ]);

  return {
    // 引号风格看全书票数：选区里可能一句对话都没有，本章也可能已被 AI 污染
    quoteStyle: workQuoteStyle ?? undefined,
    workTitle: chapter.work.title,
    chapter: {
      id: chapter.id,
      number: chapter.number,
      title: chapter.title,
      goal: chapter.goal,
      pacingLabel: chapter.pacingLabel,
      style: styleLabel(chapter.work.style),
    },
    workCore: {
      desire: chapter.work.coreDesire,
      obstacle: chapter.work.coreObstacle,
      flaw: chapter.work.coreFlaw,
      conflict: chapter.work.coreConflict,
      cost: chapter.work.coreCost,
    },
    workMeta: {
      genre: genreLabel(chapter.work.genre),
      style: styleLabel(chapter.work.style),
      tags: chapter.work.tags ?? [],
    },
    selection: {
      text: selectionText,
      before,
      after,
      fallbackToParagraph,
      fallbackToFullChapter,
    },
    characters: appearances.map((a) => ({
      name: a.character.name,
      roleType: a.character.roleType,
      intro: a.character.intro,
      desire: a.character.desire,
      flaw: a.character.flaw,
      aliases: a.character.aliases ?? [],
    })),
    worldRules: ruleLinks.map((l) => ({
      title: l.entry.title,
      summary: l.entry.summary,
      forbidden: l.entry.forbidden,
      rules: (l.entry.rules ?? []).slice(0, 3),
    })),
    openForeshadows: openFores.map((f) => ({
      title: f.title,
      importance: f.importance,
      description: cut(f.description, 100),
    })),
    relations: relations.map((r) => ({
      fromName: r.from.name,
      toName: r.to.name,
      type: r.type,
      visible: r.visible,
      note: cut(r.note, 60),
    })),
    volume: volume
      ? {
          title: volume.title,
          description: cut(volume.description, 400),
          chapterIndex: volBefore + 1,
          chapterCount: volChapterCount,
        }
      : null,
  };
}

function cut(s: string | null, max: number): string | null {
  if (!s) return null;
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function lastIndexBefore(s: string, pos: number, sep: string): number {
  const i = s.lastIndexOf(sep, Math.max(0, pos - 1));
  return i < 0 ? 0 : i + sep.length;
}

function nextIndexAfter(s: string, pos: number, sep: string): number {
  const i = s.indexOf(sep, pos);
  return i < 0 ? s.length : i;
}
