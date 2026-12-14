/**
 * 场景读取与元信息编辑。
 *
 * 写入面刻意很窄：只有作者填的那几项（标题 / 视角 / 地点 / 故事时间 / 目标 / 结果）。
 * order、plainText、wordCount 全部由正文派生，走 scene-sync，不接受外部写入——
 * 否则场景顺序会和正文里的分隔符顺序打架。
 */
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  ERROR_CODES,
  type ProseMirrorDoc,
  type SceneSummary,
  type UpdateSceneInput,
} from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { countWords, pmToPlainText } from "../../common/prosemirror";
import { joinSceneNodes, splitSceneNodes } from "../../common/scene-split";
import { hashPlainText } from "./chapters.service";
import { getWordCountMode } from "../../common/word-count-mode";
import { syncScenes } from "./scene-sync";

@Injectable()
export class ScenesService {
  constructor(private readonly prisma: PrismaService) {}

  async listByChapter(
    userId: string,
    chapterId: string,
  ): Promise<SceneSummary[]> {
    await this.assertChapter(userId, chapterId);
    const rows = await this.prisma.scene.findMany({
      where: { chapterId },
      orderBy: { order: "asc" },
    });
    return this.decorate(rows);
  }

  async listByWork(userId: string, workId: string): Promise<SceneSummary[]> {
    const work = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!work) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.WORK_NOT_FOUND, message: "work not found" },
      });
    }
    // 全书场景按阅读顺序：(volume.order, chapter.order, scene.order)
    const rows = await this.prisma.scene.findMany({
      where: { workId, chapter: { deletedAt: null } },
      orderBy: [
        { chapter: { volume: { order: "asc" } } },
        { chapter: { order: "asc" } },
        { order: "asc" },
      ],
    });
    return this.decorate(rows);
  }

  async update(
    userId: string,
    id: string,
    input: UpdateSceneInput,
  ): Promise<SceneSummary> {
    const scene = await this.prisma.scene.findUnique({ where: { id } });
    if (!scene) throw this.notFound(id);
    await this.assertChapter(userId, scene.chapterId);

    // povCharacterId 必须真属于这部作品，否则右栏会显示一个别的书里的人
    if (input.povCharacterId) {
      const ok = await this.prisma.character.findFirst({
        where: { id: input.povCharacterId, workId: scene.workId },
        select: { id: true },
      });
      if (!ok) {
        throw new NotFoundException({
          error: {
            code: ERROR_CODES.CHARACTER_NOT_FOUND,
            message: "POV character not found in this work",
          },
        });
      }
    }

    const row = await this.prisma.scene.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.povCharacterId !== undefined
          ? { povCharacterId: input.povCharacterId }
          : {}),
        ...(input.location !== undefined ? { location: input.location } : {}),
        ...(input.storyTime !== undefined ? { storyTime: input.storyTime } : {}),
        ...(input.goal !== undefined ? { goal: input.goal } : {}),
        ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
      },
    });
    return (await this.decorate([row]))[0];
  }

  /**
   * 把一场戏移到别处（同章调序，或整场搬到另一章）。
   *
   * 这是场景层里唯一"写正文"的操作：场景边界是文档里的节点，
   * 所以移动场景 = 重写源章和目标章的 contentJson，两边都要原子更新。
   *
   * 三个容易出错的点：
   *  1. 前导场没有分隔节点。它被移走后落到别人后面，必须补一个，
   *     否则会被前一场吞掉；补的时候沿用原 sceneId 才能保住元信息。
   *  2. 目标章的前导场如果被插到了后面，同理要补。joinSceneNodes 统一处理。
   *  3. 两章的 version 都要 +1。作者正开着其中一章时下一次自动保存会撞乐观锁，
   *     这是**正确**行为——正文确实被别处改了，冲突弹窗让他选。
   */
  async move(
    userId: string,
    sceneId: string,
    args: { targetChapterId: string; targetIndex: number },
  ): Promise<{ movedTo: string; scenes: SceneSummary[] }> {
    const scene = await this.prisma.scene.findUnique({ where: { id: sceneId } });
    if (!scene) throw this.notFound(sceneId);
    const src = await this.assertChapter(userId, scene.chapterId);
    const dst =
      args.targetChapterId === src.id
        ? src
        : await this.assertChapter(userId, args.targetChapterId);
    if (dst.workId !== src.workId) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: "不能把场景移到别的作品",
        },
      });
    }

    const sameChapter = src.id === dst.id;
    const srcGroups = splitSceneNodes(
      src.contentJson as ProseMirrorDoc | null,
      src.id,
    );
    const at = srcGroups.findIndex((g) => g.sceneId === sceneId);
    if (at < 0) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: "场景与正文不同步，请刷新后重试",
        },
      });
    }
    const [moving] = srcGroups.splice(at, 1);

    const dstGroups = sameChapter
      ? srcGroups
      : splitSceneNodes(dst.contentJson as ProseMirrorDoc | null, dst.id);
    const idx = Math.max(0, Math.min(args.targetIndex, dstGroups.length));
    dstGroups.splice(idx, 0, moving);

    const updates: Array<{
      id: string;
      workId: string;
      doc: ProseMirrorDoc;
    }> = sameChapter
      ? [{ id: src.id, workId: src.workId, doc: joinSceneNodes(dstGroups) }]
      : [
          { id: src.id, workId: src.workId, doc: joinSceneNodes(srcGroups) },
          { id: dst.id, workId: dst.workId, doc: joinSceneNodes(dstGroups) },
        ];

    const mode = await getWordCountMode(this.prisma, userId);
    for (const u of updates) {
      const plain = pmToPlainText(u.doc);
      await this.prisma.chapter.update({
        where: { id: u.id },
        data: {
          contentJson: u.doc as unknown as Prisma.InputJsonValue,
          plainText: plain,
          wordCount: countWords(plain, mode),
          contentHash: hashPlainText(plain),
          version: { increment: 1 },
        },
      });
    }

    // 必须在 syncScenes 之前把行的归属改过去。
    // 否则：同步源章时这行被当成"已删除的场景"清掉，同步目标章时再新建一个同 id 的行，
    // 作者填的地点 / 视角 / 目标全丢。先改归属，两次同步就都变成 update。
    if (!sameChapter) {
      await this.prisma.scene.update({
        where: { id: sceneId },
        data: { chapterId: dst.id },
      });
    }

    for (const u of updates) {
      await syncScenes(this.prisma, {
        chapterId: u.id,
        workId: u.workId,
        userId,
        doc: u.doc,
      });
    }

    return {
      movedTo: dst.id,
      scenes: await this.listByChapter(userId, dst.id),
    };
  }

  // ---------------------------------------------------------------------------

  private async decorate(
    rows: Array<{
      id: string;
      chapterId: string;
      order: number;
      title: string | null;
      povCharacterId: string | null;
      location: string | null;
      storyTime: string | null;
      goal: string | null;
      outcome: string | null;
      wordCount: number;
      conflictScore: number | null;
      excitementCount: number | null;
    }>,
  ): Promise<SceneSummary[]> {
    const povIds = [
      ...new Set(rows.map((r) => r.povCharacterId).filter((v): v is string => !!v)),
    ];
    const chars = povIds.length
      ? await this.prisma.character.findMany({
          where: { id: { in: povIds } },
          select: { id: true, name: true },
        })
      : [];
    const nameById = new Map(chars.map((c) => [c.id, c.name]));
    return rows.map((r) => ({
      id: r.id,
      chapterId: r.chapterId,
      order: r.order,
      title: r.title,
      povCharacterId: r.povCharacterId,
      povName: r.povCharacterId ? (nameById.get(r.povCharacterId) ?? null) : null,
      location: r.location,
      storyTime: r.storyTime,
      goal: r.goal,
      outcome: r.outcome,
      wordCount: r.wordCount,
      conflictScore: r.conflictScore,
      excitementCount: r.excitementCount,
    }));
  }

  private async assertChapter(userId: string, chapterId: string) {
    const ch = await this.prisma.chapter.findFirst({
      where: { id: chapterId, deletedAt: null, work: { deletedAt: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!ch) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.CHAPTER_NOT_FOUND,
          message: `Chapter ${chapterId} not found`,
        },
      });
    }
    if (ch.work.userId !== userId) {
      throw new ForbiddenException({
        error: { code: ERROR_CODES.FORBIDDEN, message: "Cross-tenant access" },
      });
    }
    return ch;
  }

  private notFound(id: string): NotFoundException {
    return new NotFoundException({
      error: {
        code: ERROR_CODES.SCENE_NOT_FOUND,
        message: `Scene ${id} not found`,
      },
    });
  }
}
