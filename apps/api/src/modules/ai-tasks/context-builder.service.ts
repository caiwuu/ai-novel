import { Injectable, NotFoundException, ForbiddenException } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { refreshChapterLinks } from "../chapters/chapter-links";
import { ERROR_CODES, type WriteContextDTO } from "@ai-novel/shared";

/**
 * §17.5 ContextBuilder — 单一服务统管 prompt 上下文装配。
 *
 * 装载顺序固定，**剪裁优先级 5 阶**（保留谁先丢谁）：
 *   1. 当前章 cursorPrefix（最高，必须）
 *   2. 出场角色 intro/desire/flaw（次高）
 *   3. 涉及世界规则 summary（中）
 *   4. 未回收伏笔 title + plantedAt（中）
 *   5. 前 3 章 summary（低，最先被砍）
 *
 * 字符预算：默认 8000 字符（模型上下文 4k token 时安全），
 * 每阶超额 → 截断该阶或丢弃低优先级阶。
 */
/** contextPrevChapters=-1 时的行数硬上限，防止长篇一次拉几千行。 */
const PREV_HARD_CAP = 200;

/**
 * 阅读顺序 = (volume.order, chapter.order)。
 *
 * `Chapter.order` 是**卷内**序号，每一卷都从 1 重新开始（见 chapters.service.create：
 * nextOrder 取的是同 volumeId 的 max+1）。`Chapter.number` 是全书递增的稳定章号，
 * 但 insertAfter 中插时不会重排，所以它也不等于阅读顺序。
 * 两个字段单独拿出来都不能表达"谁在谁前面"，必须用二元组。
 *
 * 曾经的后果：单卷作品看不出问题，一旦写进卷二，
 * "前 N 章摘要 / 上一章 digest / 场景轨迹" 会把卷一同序号的章混进来。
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

/** 与 beforeChapter 配套：按阅读顺序排序。 */
const READING_ORDER_ASC = [
  { volume: { order: "asc" as const } },
  { order: "asc" as const },
];
const READING_ORDER_DESC = [
  { volume: { order: "desc" as const } },
  { order: "desc" as const },
];

@Injectable()
export class ContextBuilderService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 用于 GET /chapters/:id/context 直接返回，也用于 worker 段落级任务装 prompt。
   *
   * @param cursorOffset plainText 偏移；缺省 = 末尾。从这里向前截 800 字给 cursorPrefix。
   * @param budget       字符预算（默认 8000，给 system+完整 context+用户 hint）。
   */
  async build(
    userId: string,
    chapterId: string,
    opts: { cursorOffset?: number; budget?: number } = {},
  ): Promise<WriteContextDTO> {
    const budget = opts.budget ?? 8000;

    const chapter = await this.prisma.chapter.findFirst({
      where: { id: chapterId, deletedAt: null },
      include: { work: true, volume: { select: { order: true } } },
    });
    if (!chapter) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.CHAPTER_NOT_FOUND, message: `Chapter ${chapterId} not found` },
      });
    }
    if (chapter.work.userId !== userId) {
      throw new ForbiddenException({
        error: { code: ERROR_CODES.FORBIDDEN, message: "Cross-tenant access" },
      });
    }
    const work = chapter.work;
    const plain = chapter.plainText ?? "";

    // ---- 1) 当前章 cursorPrefix（必须保） ----
    const cursorOffset = Math.min(
      opts.cursorOffset ?? plain.length,
      plain.length,
    );
    const PREFIX_MAX = 800;
    const prefixStart = Math.max(0, cursorOffset - PREFIX_MAX);
    const cursorPrefix = plain.slice(prefixStart, cursorOffset);

    // M3 补全：存量章节惰性回填「出场角色 / 涉及规则」关联
    // （历史章节从未保存过就没有匹配数据，第一次查看 context 时补一次）
    if (plain.length > 30) {
      const linked = await this.prisma.characterAppearance.count({
        where: { chapterId },
      });
      if (linked === 0) {
        await refreshChapterLinks(
          this.prisma,
          chapter.workId,
          chapterId,
          plain,
        ).catch(() => {});
      }
    }

    // 带几章前文由用户设置决定（-1 = 全部，0 = 不带，默认 3）
    const wantPrev = await this.prevChaptersSetting(userId);
    // 卷序缺失（理论上不会，volume 是必填外键）时退化为 0，等价于"只看同卷"
    const volOrder = chapter.volume?.order ?? 0;

    // ---- 1.5) 光标所在的场景 ----
    // 比 cursorPrefix 机械截 800 字准得多：给 AI 一个完整叙事单元 + 它的地点/视角/目标
    const sceneCtx = await this.loadCurrentScene(chapterId, cursorOffset);

    // ---- 2-5) 并行加载，外面再剪裁 ----
    const [
      chars,
      rules,
      fores,
      prevs,
      materials,
      volume,
      prevChapterDigest,
      sceneTrail,
    ] = await Promise.all([
        this.loadCharacters(chapter.workId, chapterId),
        this.loadWorldRules(chapter.workId, chapterId),
        this.loadOpenForeshadows(chapter.workId),
        this.loadPrevSummaries(
          chapter.workId,
          chapter.order,
          chapter.volumeId,
          volOrder,
          wantPrev,
        ),
        this.loadMaterials(userId, chapter.workId),
        this.loadVolume(chapter.volumeId, chapter.order),
        this.loadPrevChapterDigest(
          chapter.workId,
          chapter.volumeId,
          volOrder,
          chapter.order,
        ),
        this.loadSceneTrail(
          chapter.workId,
          chapter.volumeId,
          volOrder,
          chapter.order,
          chapterId,
        ),
      ]);
    // 关系依赖角色集合，必须等 chars 出来再查
    const relations = await this.loadRelations(
      chapter.workId,
      chars.items.map((c) => c.id),
    );

    // ---- 字符预算分配 ----
    // 优先级从高到低：cursorPrefix（必）→ chars → rules → fores → prevs
    let used = byteish(cursorPrefix);
    const trimmedChars = trimList(chars.items, budget * 0.25 - used + 0, (c) =>
      c.intro?.length ?? 0,
    );
    used += trimmedChars.totalLen;
    const trimmedRules = trimList(rules.items, budget * 0.2, (r) =>
      r.summary?.length ?? 0,
    );
    used += trimmedRules.totalLen;
    const trimmedFores = trimList(fores, budget * 0.15, (f) =>
      f.title.length + (f.plantedAt?.length ?? 0),
    );
    used += trimmedFores.totalLen;
    const remaining = Math.max(0, budget - used);
    const trimmedPrevs = trimPrevSummaries(
      prevs,
      remaining,
      (p) => p.summary?.length ?? 0,
    );

    return {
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
        genre: work.genre,
        style: work.style,
        tags: work.tags ?? [],
      },
      prevSummaries: trimmedPrevs.items,
      characters: trimmedChars.items,
      charactersFallback: chars.fallback,
      worldRules: trimmedRules.items,
      worldRulesFallback: rules.fallback,
      openForeshadows: trimmedFores.items,
      materials,
      volume,
      relations,
      prevChapterDigest,
      recentScenes: sceneTrail.recentScenes,
      chapterBeats: sceneTrail.chapterBeats,
      currentScene: sceneCtx.currentScene,
      prevSceneTail: sceneCtx.prevSceneTail,
    };
  }

  // ===========================================================================

  /**
   * 光标落在哪一场，以及上一场的收尾。
   *
   * Scene 行由保存正文时从 sceneBreak 节点派生（scene-sync.ts）。
   * 章里没有分隔符时只有一条「前导场」= 整章，字段照常有值，
   * 所以存量章节不需要任何迁移。
   */
  private async loadCurrentScene(chapterId: string, cursorOffset: number) {
    const scenes = await this.prisma.scene.findMany({
      where: { chapterId },
      orderBy: { order: "asc" },
      select: {
        id: true,
        order: true,
        title: true,
        povCharacterId: true,
        location: true,
        storyTime: true,
        goal: true,
        plainText: true,
      },
    });
    if (scenes.length === 0) return { currentScene: null, prevSceneTail: null };

    // 按累计长度定位光标所在段；段间在整章 plainText 里有一个换行连接
    let acc = 0;
    let idx = scenes.length - 1;
    for (let i = 0; i < scenes.length; i++) {
      acc += (scenes[i].plainText ?? "").length;
      if (cursorOffset <= acc) {
        idx = i;
        break;
      }
      acc += 1;
    }

    const cur = scenes[idx];
    const povName = cur.povCharacterId
      ? ((
          await this.prisma.character.findUnique({
            where: { id: cur.povCharacterId },
            select: { name: true },
          })
        )?.name ?? null)
      : null;
    const prevText = idx > 0 ? (scenes[idx - 1].plainText ?? "") : "";

    return {
      currentScene: {
        id: cur.id,
        index: idx + 1,
        total: scenes.length,
        title: cur.title,
        povName,
        location: cur.location,
        storyTime: cur.storyTime,
        goal: cur.goal,
        text: truncate(cur.plainText, 1500) ?? "",
      },
      prevSceneTail: prevText ? prevText.slice(-200) : null,
    };
  }

  /** 用户没建过设置行时按默认 3 章走，不为此写库。 */
  private async prevChaptersSetting(userId: string): Promise<number> {
    const row = await this.prisma.userSettings.findUnique({
      where: { userId },
      select: { contextPrevChapters: true },
    });
    return row?.contextPrevChapters ?? 3;
  }

  private async loadCharacters(
    workId: string,
    chapterId: string,
  ): Promise<{
    items: Array<{
      id: string;
      name: string;
      roleType: string;
      intro: string | null;
      desire: string | null;
      flaw: string | null;
    }>;
    fallback: boolean;
  }> {
    const appearances = await this.prisma.characterAppearance.findMany({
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
    });
    if (appearances.length > 0) {
      return { items: appearances.map((a) => a.character), fallback: false };
    }
    // 兜底：本章没识别到出场角色 → 返回作品内 hero/heroine/villain（最多 3 个）
    const fallbackChars = await this.prisma.character.findMany({
      where: {
        workId,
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
    return { items: fallbackChars, fallback: true };
  }

  /**
   * `fallback=true` 表示这一章没有识别到任何涉及的规则，返回的是全书置顶规则。
   * 展示端必须能分辨——否则会把"作品的通用设定"说成"本章相关"。
   */
  private async loadWorldRules(workId: string, chapterId: string) {
    // forbidden / rules 也要带上：禁忌是写作红线，rules 是比 summary 更硬的可判定条款
    const sel = {
      id: true,
      title: true,
      category: true,
      summary: true,
      forbidden: true,
      rules: true,
    } as const;
    const links = await this.prisma.worldEntryChapter.findMany({
      where: { chapterId },
      include: { entry: { select: sel } },
      take: 8,
    });
    if (links.length > 0) {
      return { items: links.map((l) => capRules(l.entry)), fallback: false };
    }
    // 兜底除了置顶规则，禁忌条目也一并带上——红线不该因为本章没提到就消失
    const pinned = await this.prisma.worldEntry.findMany({
      where: { workId, OR: [{ pinned: true }, { forbidden: true }] },
      orderBy: [{ forbidden: "desc" }, { pinned: "desc" }],
      select: sel,
      take: 5,
    });
    return { items: pinned.map(capRules), fallback: true };
  }

  /**
   * 当前卷 = 主线定位。AI 需要知道这一卷要完成什么戏剧任务、本章处在卷内什么位置。
   */
  private async loadVolume(volumeId: string, chapterOrder: number) {
    const vol = await this.prisma.volume.findFirst({
      where: { id: volumeId, deletedAt: null },
      select: {
        id: true,
        title: true,
        description: true,
        order: true,
        targetChapters: true,
      },
    });
    if (!vol) return undefined;
    const [chapterCount, before] = await Promise.all([
      this.prisma.chapter.count({ where: { volumeId, deletedAt: null } }),
      this.prisma.chapter.count({
        where: { volumeId, deletedAt: null, order: { lt: chapterOrder } },
      }),
    ]);
    return {
      id: vol.id,
      title: vol.title,
      description: truncate(vol.description, 400),
      order: vol.order,
      chapterIndex: before + 1,
      chapterCount,
      targetChapters: vol.targetChapters,
    };
  }

  /**
   * 在场角色之间的关系（含暗线）。只取两端都在 characterIds 里的边，
   * 避免把整张关系网倒进 prompt。
   */
  private async loadRelations(workId: string, characterIds: string[]) {
    if (characterIds.length < 2) return [];
    const rels = await this.prisma.characterRelation.findMany({
      where: {
        workId,
        fromId: { in: characterIds },
        toId: { in: characterIds },
      },
      include: {
        from: { select: { name: true } },
        to: { select: { name: true } },
      },
      take: 12,
    });
    return rels.map((r) => ({
      id: r.id,
      fromName: r.from.name,
      toName: r.to.name,
      type: r.type,
      visible: r.visible,
      note: truncate(r.note, 60),
    }));
  }

  /** 上一章 digest：承接场景 / 地点 / 情绪，比 60 字的 summary 有用得多。 */
  private async loadPrevChapterDigest(
    workId: string,
    volumeId: string,
    volumeOrder: number,
    currentOrder: number,
  ) {
    const prev = await this.prisma.chapter.findFirst({
      where: beforeChapter(workId, volumeId, volumeOrder, currentOrder),
      orderBy: READING_ORDER_DESC,
      select: { number: true, title: true, digest: true },
    });
    if (!prev?.digest) return null;
    return {
      number: prev.number,
      title: prev.title,
      digest: truncate(prev.digest, 400) as string,
    };
  }

  /**
   * 场景轨迹 + 本章节拍，取自 chapter_digest 落库的 scenes / beats。
   * 取本章往前 3 章加本章，让 AI 知道故事物理上走到了哪儿、本章已经演过什么。
   */
  private async loadSceneTrail(
    workId: string,
    volumeId: string,
    volumeOrder: number,
    currentOrder: number,
    chapterId: string,
  ) {
    const rows = await this.prisma.chapter.findMany({
      where: beforeChapter(workId, volumeId, volumeOrder, currentOrder, true),
      orderBy: READING_ORDER_DESC,
      take: 4,
      select: { id: true, number: true, title: true, scenes: true, beats: true },
    });
    const asc = rows.reverse();
    const recentScenes = asc
      .filter((c) => c.scenes.length > 0)
      .map((c) => ({
        number: c.number,
        title: c.title,
        scenes: c.scenes.slice(0, 8),
        isCurrent: c.id === chapterId,
      }));
    const current = asc.find((c) => c.id === chapterId);
    const chapterBeats = Array.isArray(current?.beats)
      ? (current.beats as Array<{ type?: unknown; desc?: unknown }>)
          .filter((b) => typeof b?.type === "string" && typeof b?.desc === "string")
          .map((b) => ({ type: b.type as string, desc: b.desc as string }))
          .slice(0, 10)
      : [];
    return { recentScenes, chapterBeats };
  }

  /**
   * M7.4c：素材库注入（与 worker 端 write-context.ts 同一规则：
   * 本作品 + 全局，pinned 优先，cap 3，content 截 200 字）。
   * 这里仅用于展示（RightPanel 上下文预览），usageCount 由 worker 端在真正
   * 进入 prompt 时递增。
   */
  private async loadMaterials(userId: string, workId: string) {
    const items = await this.prisma.materialItem.findMany({
      // 与 worker 一致：全局素材只有置顶的才进上下文
      where: { userId, OR: [{ workId }, { workId: null, pinned: true }] },
      orderBy: [
        { pinned: "desc" },
        { usageCount: "desc" },
        { updatedAt: "desc" },
      ],
      take: 3,
      select: { id: true, kind: true, title: true, content: true },
    });
    return items.map((m) => ({
      ...m,
      content:
        m.content.length > 200 ? m.content.slice(0, 200) + "…" : m.content,
    }));
  }

  private async loadOpenForeshadows(workId: string) {
    const list = await this.prisma.foreshadow.findMany({
      where: {
        workId,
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
    });
    return list.map((f) => ({ ...f, description: truncate(f.description, 100) }));
  }

  /**
   * 取当前章往前的 N 章 summary（同卷优先；不够则跨卷）。
   *
   * N 来自用户设置 contextPrevChapters：-1 = 全部（仍受 PREV_HARD_CAP 与字符预算约束），
   * 0 = 不带前文。
   */
  private async loadPrevSummaries(
    workId: string,
    currentOrder: number,
    volumeId: string,
    volumeOrder: number,
    want: number,
  ): Promise<
    Array<{
      chapterId: string;
      number: number;
      title: string;
      summary: string | null;
      stale?: boolean;
    }>
  > {
    const sel = {
      id: true,
      number: true,
      order: true,
      title: true,
      summary: true,
      summaryEditedAt: true,
      summaryHash: true,
      contentHash: true,
    } as const;
    if (want === 0) return [];
    // -1 = 全部，但仍要有个硬上限，避免长篇一次拉几千行；超出部分由字符预算再砍
    const limit = want < 0 ? PREV_HARD_CAP : Math.min(want, PREV_HARD_CAP);

    // 一次查完：按阅读顺序倒着取 limit 条，再翻正。
    // 旧实现拆成「同卷 + 跨卷补齐」两步，而跨卷那步用 order 跨卷比较（order 是卷内序），
    // 卷首章会补不到任何前文。
    const rows = await this.prisma.chapter.findMany({
      where: beforeChapter(workId, volumeId, volumeOrder, currentOrder),
      orderBy: READING_ORDER_DESC,
      take: limit,
      select: sel,
    });
    const items = rows.reverse();
    return items.map((c) => ({
      chapterId: c.id,
      number: c.number,
      title: c.title,
      summary: c.summary,
      // 正文改过而摘要未重新生成（手改的视为权威，不标过期）
      stale:
        !!c.summary &&
        !c.summaryEditedAt &&
        !!c.contentHash &&
        c.summaryHash !== c.contentHash,
    }));
  }

  /**
   * §17.5.4 inline summary 兜底（D17 第三档）。
   *
   * 在 enqueue 段落级任务前调用：检测前 3 章中有没有 summary 缺失，
   * 缺失的 → 同步 LLM 生成（短，3-5s）。这里只标记"需要生成"，由调用方决定
   * 是否真的同步等。M3.3 简化方案：缺失则直接 enqueue chapter_summary（不阻塞），
   * 前端先看到任务进度，summary 之后到位。
   *
   * 返回需要补的 chapterId 列表，调用方负责入队。
   */
  async findMissingSummaries(
    userId: string,
    chapterId: string,
  ): Promise<string[]> {
    const ch = await this.prisma.chapter.findFirst({
      where: { id: chapterId, deletedAt: null },
      include: { work: { select: { userId: true } } },
    });
    if (!ch || ch.work.userId !== userId) return [];

    const prev = await this.prisma.chapter.findMany({
      where: {
        workId: ch.workId,
        deletedAt: null,
        order: { lt: ch.order },
        plainText: { not: null },
      },
      orderBy: { order: "desc" },
      take: 3,
      select: { id: true, summary: true, plainText: true },
    });
    return prev
      .filter((c) => !c.summary && (c.plainText?.length ?? 0) > 50)
      .map((c) => c.id);
  }
}

// ============================================================================
// helpers
// ============================================================================

function byteish(s: string): number {
  return s?.length ?? 0;
}

/** 可空文本截断，超长补省略号。用于卷描述 / 伏笔说明 / 关系备注等长文本字段。 */
function truncate(s: string | null, max: number): string | null {
  if (!s) return null;
  return s.length > max ? s.slice(0, max) + "…" : s;
}

/** 结构化条款只取前 3 条，避免一条规则就把预算吃光。 */
function capRules<T extends { rules?: string[] }>(entry: T): T {
  return entry.rules?.length ? { ...entry, rules: entry.rules.slice(0, 3) } : entry;
}

/**
 * 前文摘要专用：预算不够时从**最旧**的开始丢，保留离当前章最近的若干章。
 *
 * 不能直接用 trimList——它从数组头部开始保留，而前文摘要是按章序升序排的，
 * 头部是最旧的章。条数少（默认 3 章）时无所谓，一旦用户把
 * contextPrevChapters 设成 -1，就会变成"留下第 1-50 章、丢掉最近 30 章"，
 * 恰好与需要相反。
 */
function trimPrevSummaries<T>(
  ascList: T[],
  budget: number,
  sizer: (item: T) => number,
): { items: T[]; totalLen: number } {
  const kept: T[] = [];
  let total = 0;
  for (let i = ascList.length - 1; i >= 0; i--) {
    const len = sizer(ascList[i]) + 30;
    if (total + len > budget && kept.length > 0) break;
    kept.unshift(ascList[i]);
    total += len;
  }
  return { items: kept, totalLen: total };
}

/**
 * 给定预算，按"完整 → 砍尾"的策略保留前 N 个，超预算的整条丢弃。
 * 简单线性，足够 MVP 用。
 */
function trimList<T>(
  list: T[],
  budget: number,
  sizer: (item: T) => number,
): { items: T[]; totalLen: number } {
  const out: T[] = [];
  let total = 0;
  for (const it of list) {
    const len = sizer(it) + 30; // 30 留给 label / json 包装开销
    if (total + len > budget && out.length > 0) break;
    out.push(it);
    total += len;
  }
  return { items: out, totalLen: total };
}

