import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";
import type { ForeshadowStatus, ForeshadowSummary } from "@ai-novel/shared";
import type { Foreshadow } from "@prisma/client";
import type { CreateForeshadowDto, UpdateForeshadowDto } from "./dto";

@Injectable()
export class ForeshadowsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, workId: string): Promise<ForeshadowSummary[]> {
    await this.assertWork(userId, workId);
    const rows = await this.prisma.foreshadow.findMany({
      where: { workId },
      orderBy: [{ status: "asc" }, { createdAt: "asc" }],
    });
    return rows.map(toSummary);
  }

  async create(
    userId: string,
    workId: string,
    dto: CreateForeshadowDto,
  ): Promise<ForeshadowSummary> {
    await this.assertWork(userId, workId);
    const row = await this.prisma.foreshadow.create({
      data: {
        id: newId("fs"),
        workId,
        userId,
        title: dto.title,
        description: dto.description,
        plantedAt: dto.plantedAt,
        expectedAt: dto.expectedAt,
        resolvedAt: dto.resolvedAt,
        status: dto.status ?? "planned",
        importance: dto.importance ?? 1,
      },
    });
    await this.syncChapterLinks(row);
    return toSummary(row);
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateForeshadowDto,
  ): Promise<ForeshadowSummary> {
    const existing = await this.assertOwned(userId, id);
    const row = await this.prisma.foreshadow.update({
      where: { id: existing.id },
      data: dto,
    });
    await this.syncChapterLinks(row);
    return toSummary(row);
  }

  /**
   * 把 plantedAt / resolvedAt（都是章节 id）同步成 ChapterForeshadow 关联行。
   *
   * 这张表此前**从未被写入过**：只有 chapter-context 和 writeForeshadowLost 在读它。
   * 后果是 digest 提示词里的「已知关联伏笔」永远为空，而伏笔丢失检测算出的
   * 「最近一次推进」恒为第 0 章 —— 书一过第 8 章所有伏笔全部误报。
   *
   * 关联表用 (chapterId, foreshadowId, role) 做主键，所以同一条伏笔在同一章里
   * 既可以是 plant 也可以是 resolve，互不冲突。
   */
  private async syncChapterLinks(row: Foreshadow): Promise<void> {
    const wanted: Array<{ chapterId: string; role: string }> = [];
    if (row.plantedAt) wanted.push({ chapterId: row.plantedAt, role: "plant" });
    if (row.resolvedAt)
      wanted.push({ chapterId: row.resolvedAt, role: "resolve" });

    // 章节可能已被删除或本就不属于这部作品，先过滤掉，否则外键会炸
    const valid = wanted.length
      ? await this.prisma.chapter.findMany({
          where: {
            id: { in: wanted.map((w) => w.chapterId) },
            workId: row.workId,
            deletedAt: null,
          },
          select: { id: true },
        })
      : [];
    const validIds = new Set(valid.map((c) => c.id));
    const rows = wanted.filter((w) => validIds.has(w.chapterId));

    // 全量重建这条伏笔的链接：plantedAt 被改到别的章时，旧链接必须跟着消失
    await this.prisma.$transaction([
      this.prisma.chapterForeshadow.deleteMany({
        where: { foreshadowId: row.id },
      }),
      ...(rows.length
        ? [
            this.prisma.chapterForeshadow.createMany({
              data: rows.map((r) => ({
                chapterId: r.chapterId,
                foreshadowId: row.id,
                role: r.role,
              })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.assertOwned(userId, id);
    await this.prisma.foreshadow.delete({ where: { id: existing.id } });
  }

  // ---- helpers ----

  private async assertWork(userId: string, workId: string) {
    const work = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!work) {
      throw new NotFoundException({
        code: "WORK_NOT_FOUND",
        message: "作品不存在",
      });
    }
  }

  private async assertOwned(userId: string, id: string): Promise<Foreshadow> {
    const row = await this.prisma.foreshadow.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException({
        code: "FORESHADOW_NOT_FOUND",
        message: "伏笔不存在",
      });
    }
    if (row.userId !== userId) {
      throw new ForbiddenException({
        code: "FORBIDDEN",
        message: "不属于当前用户",
      });
    }
    return row;
  }
}

function toSummary(row: Foreshadow): ForeshadowSummary {
  return {
    id: row.id,
    workId: row.workId,
    title: row.title,
    description: row.description,
    plantedAt: row.plantedAt,
    expectedAt: row.expectedAt,
    resolvedAt: row.resolvedAt,
    status: row.status as ForeshadowStatus,
    importance: row.importance,
    updatedAt: row.updatedAt.toISOString(),
  };
}
