import { genreLabel, styleLabel } from "@ai-novel/shared";
/**
 * §18.4 体检任务的 ctx loader。每个体检 type 一个函数。
 */
import { getPrisma } from "../db";
import type {
  ChapterCheckCtx,
  ConsistencyCharacterCtx,
  ConsistencyWorldRuleCtx,
  CoreCheckCtx,
  PacingCheckCtx,
  TimelineCheckCtx,
} from "../prompts/analyze-builders";

const PLAINTEXT_MAX = 5000;

/**
 * 全书章节的阅读顺序 = (volume.order, chapter.order)。
 * `Chapter.order` 是卷内序号（每卷从 1 重来），单独按它跨卷排会把各卷交错在一起，
 * 送给 pacing_check / core_check 的章节表顺序就是乱的。
 */
const READING_ORDER_ASC = [
  { volume: { order: "asc" as const } },
  { order: "asc" as const },
];

// ============================================================================
// chapter_check
// ============================================================================

export async function loadChapterCheckCtx(chapterId: string): Promise<ChapterCheckCtx> {
  const prisma = getPrisma();
  const chapter = await prisma.chapter.findUnique({
    where: { id: chapterId },
    include: { work: true },
  });
  if (!chapter) throw new Error(`chapter ${chapterId} not found`);

  const [chars, rules, scenes] = await Promise.all([
    prisma.characterAppearance.findMany({
      where: { chapterId },
      include: { character: true },
      orderBy: { count: "desc" },
      take: 8,
    }),
    prisma.worldEntryChapter.findMany({
      where: { chapterId },
      include: { entry: true },
      take: 8,
    }),
    prisma.scene.findMany({
      where: { chapterId },
      orderBy: { order: "asc" },
      select: { order: true, title: true, plainText: true },
    }),
  ]);

  const work = chapter.work;
  return {
    workTitle: work.title,
    workGenre: genreLabel(work.genre),
    workStyle: styleLabel(work.style),
    workCore: {
      desire: work.coreDesire,
      obstacle: work.coreObstacle,
      flaw: work.coreFlaw,
      conflict: work.coreConflict,
      cost: work.coreCost,
    },
    chapter: {
      number: chapter.number,
      title: chapter.title,
      goal: chapter.goal,
      digest: chapter.digest,
      plainText: truncate(chapter.plainText ?? ""),
      rawLength: (chapter.plainText ?? "").length,
    },
    characters: chars.map((a) => ({
      name: a.character.name,
      roleType: a.character.roleType,
      flaw: a.character.flaw,
    })),
    worldRules: rules.map((r) => ({
      title: r.entry.title,
      summary: r.entry.summary,
    })),
    // 每场给 300 字摘录就够模型判断张力了，全文塞进去会把 prompt 撑爆
    scenes: scenes.map((s) => ({
      index: s.order + 1,
      title: s.title,
      excerpt: (s.plainText ?? "").slice(0, 300),
    })),
  };
}

// ============================================================================
// consistency_character
// ============================================================================

export async function loadConsistencyCharacterCtx(
  characterId: string,
): Promise<ConsistencyCharacterCtx | null> {
  const prisma = getPrisma();
  const ch = await prisma.character.findUnique({
    where: { id: characterId },
    include: { work: { select: { title: true } } },
  });
  if (!ch) return null;
  const [apps, latest, povScenes] = await Promise.all([
    prisma.characterAppearance.findMany({
      where: { characterId },
      include: { chapter: { select: { id: true, number: true, title: true, digest: true, deletedAt: true } } },
      orderBy: { chapter: { number: "asc" } },
    }),
    // 「已写到第几章」只算写出来的章（有 digest）：大纲导入建出的空章不算，
    // 否则第 1 章刚写完就报「主角连续 9 章未出场」
    prisma.chapter.findFirst({
      where: { workId: ch.workId, deletedAt: null, digest: { not: null } },
      orderBy: { number: "desc" },
      select: { number: true },
    }),
    // 该角色担任视角人物的场次 —— 视角越界检查的依据
    prisma.scene.findMany({
      where: {
        povCharacterId: characterId,
        chapter: { deletedAt: null },
      },
      orderBy: [{ chapter: { order: "asc" } }, { order: "asc" }],
      take: 12,
      select: {
        order: true,
        title: true,
        location: true,
        plainText: true,
        chapter: { select: { number: true } },
      },
    }),
  ]);
  const chapters = apps
    .filter((a) => a.chapter.deletedAt === null)
    .map((a) => ({
      chapterId: a.chapter.id,
      number: a.chapter.number,
      title: a.chapter.title,
      digest: a.chapter.digest,
    }));
  return {
    workTitle: ch.work.title,
    character: {
      name: ch.name,
      roleType: ch.roleType,
      desire: ch.desire,
      flaw: ch.flaw,
      arc: ch.arc,
    },
    appearances: chapters,
    latestChapterNumber: latest?.number ?? 0,
    povScenes: povScenes.map((s) => ({
      chapterNumber: s.chapter.number,
      sceneIndex: s.order + 1,
      title: s.title,
      location: s.location,
      // 400 字够判断"他知道了不该知道的事"，全文塞进去会把 prompt 撑爆
      excerpt: (s.plainText ?? "").slice(0, 400),
    })),
  };
}

// ============================================================================
// consistency_world_rule
// ============================================================================

export async function loadConsistencyWorldRuleCtx(
  entryId: string,
): Promise<ConsistencyWorldRuleCtx | null> {
  const prisma = getPrisma();
  const e = await prisma.worldEntry.findUnique({
    where: { id: entryId },
    include: { work: { select: { title: true } } },
  });
  if (!e) return null;
  const links = await prisma.worldEntryChapter.findMany({
    where: { entryId },
    include: { chapter: { select: { id: true, number: true, title: true, digest: true, deletedAt: true } } },
    orderBy: { chapter: { number: "asc" } },
  });
  const chapters = links
    .filter((l) => l.chapter.deletedAt === null)
    .map((l) => ({
      chapterId: l.chapter.id,
      number: l.chapter.number,
      title: l.chapter.title,
      digest: l.chapter.digest,
    }));
  return {
    workTitle: e.work.title,
    rule: {
      title: e.title,
      category: e.category,
      summary: e.summary,
      desc: e.desc,
    },
    involvedChapters: chapters,
  };
}

// ============================================================================
// pacing_check / core_check —— 拉全书 chapter 列表
// ============================================================================

export async function loadAllChaptersForWork(
  workId: string,
): Promise<
  Array<{
    id: string;
    number: number;
    title: string;
    digest: string | null;
  }>
> {
  const prisma = getPrisma();
  const list = await prisma.chapter.findMany({
    where: { workId, deletedAt: null },
    orderBy: READING_ORDER_ASC,
    select: { id: true, number: true, title: true, digest: true },
  });
  return list;
}

export async function loadPacingCheckCtx(workId: string): Promise<PacingCheckCtx> {
  const prisma = getPrisma();
  const work = await prisma.work.findUnique({ where: { id: workId } });
  if (!work) throw new Error(`work ${workId} not found`);
  // 同 core_check：未动笔的章不进节奏表，否则模型会给空章编节奏
  const chapters = await prisma.chapter.findMany({
    where: { workId, deletedAt: null, digest: { not: null } },
    orderBy: READING_ORDER_ASC,
    select: {
      number: true,
      title: true,
      digest: true,
      conflictScore: true,
      excitementCount: true,
    },
  });
  return {
    workTitle: work.title,
    workGenre: genreLabel(work.genre),
    workStyle: styleLabel(work.style),
    chapters: chapters.map((c) => ({
      number: c.number,
      title: c.title,
      digest: c.digest,
      conflictScore: c.conflictScore,
      excitementCount: c.excitementCount,
    })),
  };
}

/**
 * 时间线检查：全书场景按阅读顺序 (volume.order, chapter.order, scene.order)。
 * 场景层之前根本没法做这件事——时间和地点是场级属性，章级只有一个笼统的 digest。
 */
export async function loadTimelineCheckCtx(
  workId: string,
): Promise<TimelineCheckCtx | null> {
  const prisma = getPrisma();
  const work = await prisma.work.findUnique({
    where: { id: workId },
    select: { title: true },
  });
  if (!work) return null;
  const rows = await prisma.scene.findMany({
    where: { workId, chapter: { deletedAt: null } },
    orderBy: [
      { chapter: { volume: { order: "asc" } } },
      { chapter: { order: "asc" } },
      { order: "asc" },
    ],
    take: 200,
    select: {
      order: true,
      title: true,
      location: true,
      storyTime: true,
      plainText: true,
      chapter: { select: { id: true, number: true } },
    },
  });
  if (rows.length === 0) return null;
  return {
    workTitle: work.title,
    scenes: rows.map((s) => ({
      chapterId: s.chapter.id,
      chapterNumber: s.chapter.number,
      sceneIndex: s.order + 1,
      title: s.title,
      location: s.location,
      storyTime: s.storyTime,
      // 200 字够看出时间地点线索；全书 200 场时这已经是 4 万字的 prompt 了
      excerpt: (s.plainText ?? "").slice(0, 200),
    })),
  };
}

export async function loadCoreCheckCtx(workId: string): Promise<CoreCheckCtx> {
  const prisma = getPrisma();
  const work = await prisma.work.findUnique({ where: { id: workId } });
  if (!work) throw new Error(`work ${workId} not found`);
  // 只给已经写出来的章（有 digest 的）。未动笔的章若以「（无 digest）」占一行，
  // 模型会替它编出内容再据此报漂移（曾凭空引用第 14 章「摘要」里根本不存在的一句话）。
  const chapters = await prisma.chapter.findMany({
    where: { workId, deletedAt: null, digest: { not: null } },
    orderBy: READING_ORDER_ASC,
    select: { id: true, number: true, title: true, digest: true },
  });
  // 找主角名（roleType=hero 的第一个）
  const hero = await prisma.character.findFirst({
    where: { workId, roleType: "hero" },
    select: { name: true },
  });
  return {
    workTitle: work.title,
    workCore: {
      desire: work.coreDesire,
      obstacle: work.coreObstacle,
      flaw: work.coreFlaw,
      conflict: work.coreConflict,
      cost: work.coreCost,
    },
    chapters: chapters.map((c) => ({
      chapterId: c.id,
      number: c.number,
      title: c.title,
      digest: c.digest,
    })),
    heroName: hero?.name ?? null,
  };
}

function truncate(t: string): string {
  if (t.length <= PLAINTEXT_MAX) return t;
  const head = Math.floor(PLAINTEXT_MAX * 0.6);
  const tail = PLAINTEXT_MAX - head - 30;
  return t.slice(0, head) + "\n\n（…中间省略…）\n\n" + t.slice(t.length - tail);
}
