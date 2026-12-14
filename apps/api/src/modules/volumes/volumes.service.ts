import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";
import {
  ERROR_CODES,
  type CreateVolumeInput,
  type UpdateVolumeInput,
  type VolumeSummary,
} from "@ai-novel/shared";

@Injectable()
export class VolumesService {
  constructor(private readonly prisma: PrismaService) {}

  async listByWork(userId: string, workId: string): Promise<VolumeSummary[]> {
    await this.assertWork(userId, workId);
    const rows = await this.prisma.volume.findMany({
      where: { workId, deletedAt: null },
      orderBy: { order: "asc" },
      include: {
        chapters: {
          where: { deletedAt: null },
          select: { wordCount: true },
        },
      },
    });
    return rows.map((v) => this.toSummary(v));
  }

  async create(
    userId: string,
    workId: string,
    dto: CreateVolumeInput,
  ): Promise<VolumeSummary> {
    await this.assertWork(userId, workId);
    const title = (dto.title ?? "").trim();
    if (title.length === 0) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: "Volume title required",
        },
      });
    }

    // 末尾 order
    const last = await this.prisma.volume.findFirst({
      where: { workId, deletedAt: null },
      orderBy: { order: "desc" },
      select: { order: true },
    });

    const created = await this.prisma.volume.create({
      data: {
        id: newId("v"),
        workId,
        title,
        description: dto.description ?? null,
        targetChapters: dto.targetChapters ?? null,
        order: (last?.order ?? 0) + 1,
      },
      include: {
        chapters: {
          where: { deletedAt: null },
          select: { wordCount: true },
        },
      },
    });
    return this.toSummary(created);
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateVolumeInput,
  ): Promise<VolumeSummary> {
    await this.assertOwner(userId, id);
    const data: Record<string, unknown> = {};
    if (dto.title !== undefined) {
      const t = dto.title.trim();
      if (t.length === 0) {
        throw new NotFoundException({
          error: {
            code: ERROR_CODES.VALIDATION_FAILED,
            message: "Volume title cannot be empty",
          },
        });
      }
      data.title = t;
    }
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.targetChapters !== undefined)
      data.targetChapters = dto.targetChapters;

    const updated = await this.prisma.volume.update({
      where: { id },
      data,
      include: {
        chapters: {
          where: { deletedAt: null },
          select: { wordCount: true },
        },
      },
    });
    return this.toSummary(updated);
  }

  /**
   * 软删卷 + 把卷下未删章节迁到上一卷末尾。
   * 唯一卷不允许删 → VOLUME_HAS_NO_FALLBACK。
   */
  async remove(userId: string, id: string): Promise<{ ok: true; migratedChapters: number }> {
    const target = await this.prisma.volume.findFirst({
      where: { id, deletedAt: null },
      include: { work: { select: { userId: true } } },
    });
    if (!target) throw this.notFound(id);
    if (target.work.userId !== userId) throw this.forbidden();

    // 找上一卷（order 比它小、未删的最近一个）
    const fallback = await this.prisma.volume.findFirst({
      where: {
        workId: target.workId,
        deletedAt: null,
        order: { lt: target.order },
        NOT: { id: target.id },
      },
      orderBy: { order: "desc" },
    });

    if (!fallback) {
      // 没有上一卷 → 试找下一卷（order 比它大的最近一个）
      const next = await this.prisma.volume.findFirst({
        where: {
          workId: target.workId,
          deletedAt: null,
          order: { gt: target.order },
          NOT: { id: target.id },
        },
        orderBy: { order: "asc" },
      });
      if (!next) {
        throw new ConflictException({
          error: {
            code: ERROR_CODES.VOLUME_HAS_NO_FALLBACK,
            message: "Cannot delete the only volume",
          },
        });
      }
      return this.removeWithFallback(target.id, target.workId, next.id);
    }

    return this.removeWithFallback(target.id, target.workId, fallback.id);
  }

  private async removeWithFallback(
    targetId: string,
    workId: string,
    fallbackId: string,
  ): Promise<{ ok: true; migratedChapters: number }> {
    return this.prisma.$transaction(async (tx) => {
      // 1) fallback 卷当前 max order
      const last = await tx.chapter.findFirst({
        where: { volumeId: fallbackId, deletedAt: null },
        orderBy: { order: "desc" },
        select: { order: true },
      });
      let nextOrder = (last?.order ?? 0) + 1;

      // 2) 把 target 卷下未删章节按 order 取出
      const toMigrate = await tx.chapter.findMany({
        where: { volumeId: targetId, deletedAt: null },
        orderBy: { order: "asc" },
        select: { id: true },
      });

      for (const c of toMigrate) {
        await tx.chapter.update({
          where: { id: c.id },
          data: { volumeId: fallbackId, order: nextOrder++ },
        });
      }

      // 3) 软删 volume
      await tx.volume.update({
        where: { id: targetId },
        data: { deletedAt: new Date() },
      });

      return { ok: true as const, migratedChapters: toMigrate.length };
    });
  }

  async restore(userId: string, id: string): Promise<VolumeSummary> {
    const existing = await this.prisma.volume.findFirst({
      where: { id, deletedAt: { not: null } },
      include: { work: { select: { userId: true } } },
    });
    if (!existing) throw this.notFound(id);
    if (existing.work.userId !== userId) throw this.forbidden();

    const restored = await this.prisma.volume.update({
      where: { id },
      data: { deletedAt: null },
      include: {
        chapters: {
          where: { deletedAt: null },
          select: { wordCount: true },
        },
      },
    });
    return this.toSummary(restored);
  }

  // ===== helpers =====

  private async assertWork(userId: string, workId: string) {
    const work = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!work) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.WORK_NOT_FOUND,
          message: `Work ${workId} not found`,
        },
      });
    }
  }

  private async assertOwner(userId: string, id: string) {
    const v = await this.prisma.volume.findFirst({
      where: { id, deletedAt: null },
      include: { work: { select: { userId: true } } },
    });
    if (!v) throw this.notFound(id);
    if (v.work.userId !== userId) throw this.forbidden();
  }

  private notFound(id: string): NotFoundException {
    return new NotFoundException({
      error: {
        code: ERROR_CODES.VOLUME_NOT_FOUND,
        message: `Volume ${id} not found`,
      },
    });
  }

  private forbidden(): ForbiddenException {
    return new ForbiddenException({
      error: { code: ERROR_CODES.FORBIDDEN, message: "Cross-tenant access" },
    });
  }

  private toSummary(v: {
    id: string;
    workId: string;
    title: string;
    description: string | null;
    order: number;
    targetChapters: number | null;
    createdAt: Date;
    updatedAt: Date;
    chapters: Array<{ wordCount: number }>;
  }): VolumeSummary {
    return {
      id: v.id,
      workId: v.workId,
      title: v.title,
      description: v.description,
      order: v.order,
      targetChapters: v.targetChapters,
      chapterCount: v.chapters.length,
      wordCount: v.chapters.reduce((s, c) => s + (c.wordCount ?? 0), 0),
      createdAt: v.createdAt.toISOString(),
      updatedAt: v.updatedAt.toISOString(),
    };
  }
}
