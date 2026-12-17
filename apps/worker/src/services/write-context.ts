import { genreLabel, styleLabel } from "@ai-novel/shared";
import { getPrisma } from "../db";
import { detectWorkQuoteStyle } from "./quote-style";
import type { WriteContextDTO } from "@ai-novel/shared";

/**
 * §17.5 简化版 ContextBuilder — worker 用，逻辑同 API 端 ContextBuilderService。
 * 没接 Nest DI；直接用 prisma 单例。
 *
 * 与 API 端 ContextBuilderService 保持参数和输出结构一致，但不做强校验
 * （worker 调用时 task 的 chapterId 已是合法的，已在 API 入队前校验）。
 */

const PREFIX_MAX = 800;
/** contextPrevChapters=-1 时的行数硬上限，与 api ContextBuilderService 保持一致。 */
const PREV_HARD_CAP = 200;

/** 世界规则字段：forbidden 是写作红线，rules 是比 summary 更硬的可判定条款。 */
const WORLD_ENTRY_SELECT = {
  id: true,
  title: true,
  category: true,
  summary: true,
  forbidden: true,
  rules: true,
} as const;

function truncate(s: string | null, max: number): string | null {
  if (!s) return null;
  return s.length > max ? s.slice(0, max) + "…" : s;
}

/**
 * 阅读顺序 = (volume.order, chapter.order)，与 api 端 ContextBuilderService 同口径。
 *
 * `Chapter.order` 是卷内序号，每卷从 1 重新开始；`Chapter.number` 全书递增但
 * insertAfter 中插时不重排。两者单独都表达不了"谁在谁前面"。
 * 直接按 order 跨卷比较，会把卷一同序号的章当成本章的前文。
 */
function beforeChapter(
  workId: string,
  volumeId: string,
  volumeOrder: number,
  chapterOrder: number,
  inclusive = false,
) {
  return {
    workId,
    deletedAt: null,
    OR: [
      { volume: { order: { lt: volumeOrder } } },
      {
        volumeId,
        order: inclusive ? { lte: chapterOrder } : { lt: chapterOrder },
      },
    ],
  };
}

const READING_ORDER_DESC = [
  { volume: { order: "desc" as const } },
  { order: "desc" as const },
];

/**
 * 前文摘要字符上限。
 *
 * 用户把 contextPrevChapters 设成 -1 时，长篇可能带上百章摘要，
 * 一次续写的输入就能到几万 token。这里给个上限，并且**从最旧的开始丢**——
 * 离当前章越近的摘要越重要。与 api 端 trimPrevSummaries 同策略。
 */
const PREV_SUMMARY_CHAR_CAP = 4000;

function capPrevSummaries<T extends { summary: string | null }>(
  ascList: T[],
): T[] {
  let total = 0;
  const kept: T[] = [];
  for (let i = ascList.length - 1; i >= 0; i--) {
    const len = (ascList[i].summary?.length ?? 0) + 30;
    if (total + len > PREV_SUMMARY_CHAR_CAP && kept.length > 0) break;
    kept.unshift(ascList[i]);
    total += len;
  }
  return kept;
}

/** beats 是 Json 列，落库形状由 zod 保证，读出来仍按不可信数据校验一遍。 */
function parseBeats(raw: unknown): Array<{ type: string; desc: string }> {
  if (!Array.isArray(raw)) return [];
  return (raw as Array<{ type?: unknown; desc?: unknown }>)
    .filter((b) => typeof b?.type === "string" && typeof b?.desc === "string")
    .map((b) => ({ type: b.type as string, desc: b.desc as string }))
    .slice(0, 10);
}

export async function loadWriteContext(
  chapterId: string,
  cursorOffset?: number,
  opts?: { prefixMax?: number },
): Promise<WriteContextDTO> {
  const prisma = getPrisma();
  const chapter = await prisma.chapter.findUnique({
    where: { id: chapterId },
    include: { work: true, volume: { select: { order: true } } },
  });
  if (!chapter) throw new Error(`chapter ${chapterId} not found`);
  const work = chapter.work;
  const volOrder = chapter.volume?.order ?? 0;
  const beforeHere = beforeChapter(
    chapter.workId,
    chapter.volumeId,
    volOrder,
    chapter.order,
  );
  const plain = chapter.plainText ?? "";
  const workQuoteStyle = await detectWorkQuoteStyle(prisma, chapter.workId);
  const offset = Math.min(cursorOffset ?? plain.length, plain.length);
  const prefixMax = opts?.prefixMax ?? PREFIX_MAX;
  const cursorPrefix = plain.slice(Math.max(0, offset - prefixMax), offset);

  // 带几章前文由用户设置决定：-1 = 全部（仍受 PREV_HARD_CAP 约束），0 = 不带，默认 3。
  // 必须和 api 端 ContextBuilderService 同口径，否则右栏预览与真实续写对不上。
  const settings = await prisma.userSettings.findUnique({
    where: { userId: work.userId },
    select: { contextPrevChapters: true },
  });
  const wantPrev = settings?.contextPrevChapters ?? 3;
  const prevTake =
    wantPrev < 0 ? PREV_HARD_CAP : Math.min(wantPrev, PREV_HARD_CAP);

  const [
    appearances,
    ruleLinks,
    fores,
    prevs,
    materials,
    volume,
    prevDigestRow,
    trailRows,
  ] = await Promise.all([
    prisma.characterAppearance.findMany({
      where: { chapterId },
      include: {
        character: {
          select: {
            id: true,
            name: true,
            roleType: true,
            intro: true,
            desire: true,
            flaw: true,
          },
        },
      },
      orderBy: { count: "desc" },
      take: 8,
    }),
    prisma.worldEntryChapter.findMany({
      where: { chapterId },
      include: { entry: { select: WORLD_ENTRY_SELECT } },
      take: 8,
    }),
    prisma.foreshadow.findMany({
      where: {
        workId: chapter.workId,
        status: { in: ["planned", "active"] },
      },
      select: {
        id: true,
        title: true,
        plantedAt: true,
        importance: true,
        description: true,
      },
      orderBy: [{ importance: "desc" }, { createdAt: "asc" }],
      take: 8,
    }),
    prisma.chapter.findMany({
      where: beforeHere,
      orderBy: READING_ORDER_DESC,
      take: prevTake,
      select: {
        id: true,
        number: true,
        title: true,
        summary: true,
        summaryEditedAt: true,
        summaryHash: true,
        contentHash: true,
      },
    }),
    // M7.4c：素材库，pinned 优先，最多 3 条。
    // 全局素材（没绑作品）只有置顶的才注入：否则写民国悬疑也会把测试时存的
    // 「七星龙渊 / 江湖客栈」当笔法参考塞给模型。绑定本作品的素材照常用。
    prisma.materialItem.findMany({
      where: {
        userId: work.userId,
        OR: [{ workId: chapter.workId }, { workId: null, pinned: true }],
      },
      orderBy: [{ pinned: "desc" }, { usageCount: "desc" }, { updatedAt: "desc" }],
      take: 3,
      select: { id: true, kind: true, title: true, content: true },
    }),
    // 当前卷 = 主线定位（本卷要完成什么戏剧任务）
    prisma.volume.findFirst({
      where: { id: chapter.volumeId, deletedAt: null },
      select: {
        id: true,
        title: true,
        description: true,
        order: true,
        targetChapters: true,
      },
    }),
    // 上一章 digest：承接场景 / 地点 / 情绪，比 60 字 summary 信息量大
    prisma.chapter.findFirst({
      where: beforeHere,
      orderBy: READING_ORDER_DESC,
      select: { number: true, title: true, digest: true },
    }),
    // 场景轨迹（本章 + 前 3 章的 scenes / beats，来自 chapter_digest 落库产物）
    prisma.chapter.findMany({
      where: beforeChapter(
        chapter.workId,
        chapter.volumeId,
        volOrder,
        chapter.order,
        true,
      ),
      orderBy: READING_ORDER_DESC,
      take: 4,
      select: { id: true, number: true, title: true, scenes: true, beats: true },
    }),
  ]);

  // 素材真正进入 prompt → usageCount +1（不阻塞主流程，失败无所谓）
  if (materials.length > 0) {
    prisma.materialItem
      .updateMany({
        where: { id: { in: materials.map((m) => m.id) } },
        data: { usageCount: { increment: 1 } },
      })
      .catch(() => {});
  }

  // 角色兜底（同 API 实现）
  let chars = appearances.map((a) => a.character);
  const charactersFallback = chars.length === 0;
  if (charactersFallback) {
    chars = await prisma.character.findMany({
      where: {
        workId: chapter.workId,
        roleType: { in: ["hero", "heroine", "villain"] },
      },
      select: {
        id: true,
        name: true,
        roleType: true,
        intro: true,
        desire: true,
        flaw: true,
      },
      take: 3,
      orderBy: { createdAt: "asc" },
    });
  }
  // 规则兜底：置顶规则 + 禁忌条目（红线不该因为本章没提到就消失）
  let rules = ruleLinks.map((l) => l.entry);
  const worldRulesFallback = rules.length === 0;
  if (worldRulesFallback) {
    rules = await prisma.worldEntry.findMany({
      where: {
        workId: chapter.workId,
        OR: [{ pinned: true }, { forbidden: true }],
      },
      orderBy: [{ forbidden: "desc" }, { pinned: "desc" }],
      select: WORLD_ENTRY_SELECT,
      take: 5,
    });
  }

  // 在场角色之间的关系（含暗线）。只取两端都在场的边，不把整张关系网倒进 prompt。
  const charIds = chars.map((c) => c.id);
  const relations =
    charIds.length >= 2
      ? await prisma.characterRelation.findMany({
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
      : [];

  const trailAsc = [...trailRows].reverse();

  // 光标所在的场景。比 cursorPrefix 机械截 800 字准得多：
  // 给的是一个完整叙事单元 + 它的地点 / 视角 / 目标。
  // 章里没有 sceneBreak 时只有一条「前导场」= 整章，字段照常有值。
  const sceneRows = await prisma.scene.findMany({
    where: { chapterId },
    orderBy: { order: "asc" },
    select: {
      id: true,
      title: true,
      povCharacterId: true,
      location: true,
      storyTime: true,
      goal: true,
      plainText: true,
    },
  });
  let currentScene: WriteContextDTO["currentScene"] = null;
  let prevSceneTail: string | null = null;
  if (sceneRows.length > 0) {
    let acc = 0;
    let idx = sceneRows.length - 1;
    for (let i = 0; i < sceneRows.length; i++) {
      acc += (sceneRows[i].plainText ?? "").length;
      if (offset <= acc) {
        idx = i;
        break;
      }
      acc += 1;
    }
    const cur = sceneRows[idx];
    const pov = cur.povCharacterId
      ? await prisma.character.findUnique({
          where: { id: cur.povCharacterId },
          select: { name: true },
        })
      : null;
    currentScene = {
      id: cur.id,
      index: idx + 1,
      total: sceneRows.length,
      title: cur.title,
      povName: pov?.name ?? null,
      location: cur.location,
      storyTime: cur.storyTime,
      goal: cur.goal,
      text: truncate(cur.plainText, 1500) ?? "",
    };
    const prevText = idx > 0 ? (sceneRows[idx - 1].plainText ?? "") : "";
    prevSceneTail = prevText ? prevText.slice(-200) : null;
  }

  // 卷内位置：本章是第几章 / 共几章
  const [volChapterCount, volBefore] = volume
    ? await Promise.all([
        prisma.chapter.count({
          where: { volumeId: volume.id, deletedAt: null },
        }),
        prisma.chapter.count({
          where: {
            volumeId: volume.id,
            deletedAt: null,
            order: { lt: chapter.order },
          },
        }),
      ])
    : [0, 0];

  return {
    // 引号风格看全书票数而不是本章：AI 往某一章插过一段别的引号就会让本章翻盘
    quoteStyle: workQuoteStyle ?? undefined,
    chapter: {
      id: chapter.id,
      number: chapter.number,
      title: chapter.title,
      goal: chapter.goal,
      wordCount: chapter.wordCount,
      cursorPrefix,
    },
    core: {
      desire: work.coreDesire,
      obstacle: work.coreObstacle,
      flaw: work.coreFlaw,
      conflict: work.coreConflict,
      cost: work.coreCost,
    },
    workMeta: {
      genre: genreLabel(work.genre),
      style: styleLabel(work.style),
      tags: work.tags ?? [],
    },
    prevSummaries: capPrevSummaries(
      prevs.reverse().map((c) => ({
        chapterId: c.id,
        number: c.number,
        title: c.title,
        summary: c.summary,
        // 与 API 端 ContextBuilderService 同口径：手改过的摘要视为权威，不标过期
        stale:
          !!c.summary &&
          !c.summaryEditedAt &&
          !!c.contentHash &&
          c.summaryHash !== c.contentHash,
      })),
    ),
    volume: volume
      ? {
          id: volume.id,
          title: volume.title,
          description: truncate(volume.description, 400),
          order: volume.order,
          chapterIndex: volBefore + 1,
          chapterCount: volChapterCount,
          targetChapters: volume.targetChapters,
        }
      : undefined,
    relations: relations.map((r) => ({
      id: r.id,
      fromName: r.from.name,
      toName: r.to.name,
      type: r.type,
      visible: r.visible,
      note: truncate(r.note, 60),
    })),
    prevChapterDigest: prevDigestRow?.digest
      ? {
          number: prevDigestRow.number,
          title: prevDigestRow.title,
          digest: truncate(prevDigestRow.digest, 400) as string,
        }
      : null,
    currentScene,
    prevSceneTail,
    recentScenes: trailAsc
      .filter((c) => c.scenes.length > 0)
      .map((c) => ({
        number: c.number,
        title: c.title,
        scenes: c.scenes.slice(0, 8),
        isCurrent: c.id === chapterId,
      })),
    chapterBeats: parseBeats(trailAsc.find((c) => c.id === chapterId)?.beats),
    characters: chars,
    charactersFallback,
    worldRules: rules.map((r) => ({
      ...r,
      rules: r.rules?.slice(0, 3) ?? [],
    })),
    worldRulesFallback,
    openForeshadows: fores.map((f) => ({
      ...f,
      description: truncate(f.description, 100),
    })),
    materials: materials.map((m) => ({
      ...m,
      content: m.content.length > 200 ? m.content.slice(0, 200) + "…" : m.content,
    })),
  };
}
