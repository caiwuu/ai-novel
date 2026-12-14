import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";
import {
  DEFAULT_TARGET_WORDS,
  COVER_COLORS,
  COVER_ICONS,
  ERROR_CODES,
  type CoverColor,
  type CoverIcon,
  type CursorPage,
  type TrashedWorkDTO,
  type WorkSummary,
} from "@ai-novel/shared";
import type {
  CreateWorkDto,
  ListWorksQueryDto,
  UpdateWorkDto,
} from "./dto";
import { NotFoundException, ConflictException } from "@nestjs/common";


@Injectable()
export class WorksService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    query: ListWorksQueryDto,
  ): Promise<CursorPage<WorkSummary>> {
    const limit = query.limit ?? 20;
    const where = {
      userId,
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
    };

    const rows = await this.prisma.work.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
      include: {
        _count: { select: { chapters: { where: { deletedAt: null } } } },
      },
    });

    const sliced = rows.slice(0, limit);
    const ids = sliced.map((r) => r.id);
    const wordSums = ids.length
      ? await this.prisma.chapter.groupBy({
          by: ["workId"],
          where: { workId: { in: ids }, deletedAt: null },
          _sum: { wordCount: true },
        })
      : [];
    const wordsByWork = new Map(
      wordSums.map((g) => [g.workId, g._sum.wordCount ?? 0]),
    );

    return {
      items: sliced.map((w) => this.toSummary(w, wordsByWork.get(w.id) ?? 0)),
      nextCursor: rows.length > limit ? sliced[sliced.length - 1].id : null,
    };
  }

  async findOne(userId: string, id: string) {
    return this.prisma.work.findFirst({
      where: { id, userId, deletedAt: null },
    });
  }

  async wordsOf(workId: string): Promise<number> {
    const agg = await this.prisma.chapter.aggregate({
      where: { workId, deletedAt: null },
      _sum: { wordCount: true },
    });
    return agg._sum.wordCount ?? 0;
  }

  /**
   * 回收站里的作品。子资源都是物理保留的，所以恢复后内容完整回来。
   * 这里不按 deletedAt 分页——误删的量级很小，一次列全反而更容易找。
   */
  async listTrashed(userId: string): Promise<TrashedWorkDTO[]> {
    const rows = await this.prisma.work.findMany({
      where: { userId, deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      include: {
        _count: { select: { chapters: { where: { deletedAt: null } } } },
      },
      take: 100,
    });
    if (rows.length === 0) return [];
    const wordSums = await this.prisma.chapter.groupBy({
      by: ["workId"],
      where: { workId: { in: rows.map((r) => r.id) }, deletedAt: null },
      _sum: { wordCount: true },
    });
    const wordsByWork = new Map(
      wordSums.map((g) => [g.workId, g._sum.wordCount ?? 0]),
    );
    return rows.map((w) => ({
      ...this.toSummary(w, wordsByWork.get(w.id) ?? 0),
      deletedAt: w.deletedAt!.toISOString(),
      chapterCount: w._count.chapters,
    }));
  }

  /** 从回收站恢复。幂等：没删过的作品直接返回当前状态。 */
  async restore(userId: string, id: string): Promise<WorkSummary> {
    const existing = await this.prisma.work.findFirst({ where: { id, userId } });
    if (!existing) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.WORK_NOT_FOUND,
          message: `Work ${id} not found`,
        },
      });
    }
    if (existing.deletedAt) {
      await this.prisma.work.update({
        where: { id },
        data: { deletedAt: null },
      });
    }
    const fresh = await this.prisma.work.findUniqueOrThrow({ where: { id } });
    return this.toSummary(fresh, await this.wordsOf(id));
  }

  /** 软删（幂等：已删的再删返回 ok）。子资源物理保留，列表入口均按 work.deletedAt 过滤。 */
  async softRemove(userId: string, id: string): Promise<{ ok: true }> {
    const res = await this.prisma.work.updateMany({
      where: { id, userId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (res.count === 0) {
      // 不存在或已删：区分一下,不存在给 404
      const exists = await this.prisma.work.findFirst({ where: { id, userId } });
      if (!exists) {
        throw new NotFoundException({
          error: {
            code: ERROR_CODES.WORK_NOT_FOUND,
            message: `Work ${id} not found`,
          },
        });
      }
    }
    return { ok: true };
  }

  /**
   * 永久删除：只允许回收站里的作品（与章节同语义），防止一次误调用直接毁掉在写的书。
   * 卷 / 章 / 场景 / 角色 / 设定 / 伏笔 / 报告 / 导出记录随外键级联删除；
   * 绑定此作品的灵感与素材不删，外键 SetNull 后变为全局条目（那是作者自己收藏的东西）；
   * AITask 只存 workId 字符串、无外键，保留用于成本统计。
   */
  async hardRemove(userId: string, id: string): Promise<{ ok: true }> {
    // 导出完成通知（id = n_<exportId>）没有外键：书删了它们还留在通知栏，链接点开是死的
    const exportIds = (
      await this.prisma.exportTask.findMany({
        where: { workId: id, userId, work: { deletedAt: { not: null } } },
        select: { id: true },
      })
    ).map((e) => `n_${e.id}`);
    const res = await this.prisma.work.deleteMany({
      where: { id, userId, deletedAt: { not: null } },
    });
    if (res.count > 0 && exportIds.length > 0) {
      await this.prisma.notification.deleteMany({ where: { userId, id: { in: exportIds } } });
    }
    if (res.count === 0) {
      const exists = await this.prisma.work.findFirst({ where: { id, userId }, select: { deletedAt: true } });
      if (!exists) {
        throw new NotFoundException({
          error: { code: ERROR_CODES.WORK_NOT_FOUND, message: "作品不存在" },
        });
      }
      throw new ConflictException({
        error: { code: ERROR_CODES.WORK_NOT_IN_TRASH, message: "只能永久删除回收站里的作品，请先删除" },
      });
    }
    return { ok: true };
  }

  async create(userId: string, dto: CreateWorkDto): Promise<WorkSummary> {
    const work = await this.prisma.work.create({
      data: {
        id: newId("w"),
        userId,
        title: dto.title,
        coverColor: dto.coverColor ?? this.pickRandom(COVER_COLORS),
        coverIcon: dto.coverIcon ?? this.pickRandom(COVER_ICONS),
        tags: dto.tags ?? [],
        targetWords: dto.targetWords ?? DEFAULT_TARGET_WORDS,
        status: "writing",
      },
    });
    return this.toSummary(work, 0);
  }

  /**
   * PATCH /works/:id —— 仅写入显式传入的字段。
   * undefined → 跳过；null → 清空；string/number → 设置。
   */
  async update(userId: string, id: string, dto: UpdateWorkDto) {
    const existing = await this.prisma.work.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundException({
        code: "WORK_NOT_FOUND",
        message: "作品不存在",
      });
    }

    const data: Record<string, unknown> = {};
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.genre !== undefined) data.genre = dto.genre;
    if (dto.style !== undefined) data.style = dto.style;
    if (dto.tags !== undefined) data.tags = dto.tags;
    if (dto.targetWords !== undefined) data.targetWords = dto.targetWords;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.coreDesire !== undefined) data.coreDesire = dto.coreDesire;
    if (dto.coreObstacle !== undefined) data.coreObstacle = dto.coreObstacle;
    if (dto.coreFlaw !== undefined) data.coreFlaw = dto.coreFlaw;
    if (dto.coreConflict !== undefined) data.coreConflict = dto.coreConflict;
    if (dto.coreCost !== undefined) data.coreCost = dto.coreCost;

    if (Object.keys(data).length === 0) {
      // 没有任何字段要更新，直接返回现状（避免无意义 UPDATE）
      const words = await this.wordsOf(id);
      return { ...this.toSummary(existing, words), genre: existing.genre, style: existing.style };
    }

    const updated = await this.prisma.work.update({ where: { id }, data });
    const words = await this.wordsOf(id);
    return {
      ...this.toSummary(updated, words),
      genre: updated.genre,
      style: updated.style,
      core: {
        desire: updated.coreDesire,
        obstacle: updated.coreObstacle,
        flaw: updated.coreFlaw,
        conflict: updated.coreConflict,
        cost: updated.coreCost,
      },
    };
  }

  /**
   * 把 Prisma row 折叠成前端 WorkSummary 形状（§2.10）
   */
  toSummary(
    row: {
      id: string;
      title: string;
      coverColor: string;
      coverIcon: string;
      tags: string[];
      targetWords: number | null;
      status: string;
      updatedAt: Date;
    },
    words: number,
  ): WorkSummary {
    const target = row.targetWords ?? DEFAULT_TARGET_WORDS;
    const progress = target > 0 ? Math.min(1, words / target) : 0;
    return {
      id: row.id,
      title: row.title,
      coverColor: row.coverColor as CoverColor,
      coverIcon: row.coverIcon as CoverIcon,
      tags: row.tags,
      words,
      targetWords: target,
      progress,
      lastEditAt: row.updatedAt.toISOString(),
      status: (row.status as WorkSummary["status"]) ?? "writing",
    };
  }

  private pickRandom<T>(arr: readonly T[]): T {
    return arr[Math.floor(Math.random() * arr.length)];
  }
}
