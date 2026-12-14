import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import {
  decodePinnedCursor,
  encodePinnedCursor,
  pinnedCursorFilter,
} from "../../common/cursor";
import { newId } from "../../common/ulid";
import { escapeLike } from "../../common/like-escape";
import {
  ERROR_CODES,
  type CreateMaterialInput,
  type MaterialItemDTO,
  type MaterialKind,
  type MaterialListQuery,
  type MaterialListResponse,
  type UpdateMaterialInput,
} from "@ai-novel/shared";
import type { MaterialItem } from "@prisma/client";

const VALID_KINDS: MaterialKind[] = ["scene", "prop", "dialog"];

type MaterialWithWork = MaterialItem & {
  work: { id: string; title: string } | null;
};

@Injectable()
export class MaterialsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    q: MaterialListQuery,
  ): Promise<MaterialListResponse> {
    const limit = Math.min(Math.max(q.limit ?? 30, 1), 100);
    const where: Record<string, unknown> = { userId };
    if (q.kind) where.kind = q.kind;
    if (q.workId === "global") where.workId = null;
    else if (q.workId) where.workId = q.workId;
    if (q.pinnedOnly) where.pinned = true;
    if (q.q && q.q.trim()) {
      const term = q.q.trim();
      const escaped = escapeLike(term);
      where.OR = [
        { title: { contains: escaped, mode: "insensitive" } },
        { content: { contains: escaped, mode: "insensitive" } },
        { tags: { has: term } },
      ];
    }
    const cursor = decodePinnedCursor(q.cursor);
    if (cursor) {
      const cursorOR = pinnedCursorFilter(cursor);
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: cursorOR }];
        delete where.OR;
      } else {
        where.OR = cursorOR;
      }
    }

    const [rows, total] = await Promise.all([
      this.prisma.materialItem.findMany({
        where,
        include: { work: { select: { id: true, title: true } } },
        orderBy: [
          { pinned: "desc" },
          { createdAt: "desc" },
          { id: "desc" },
        ],
        take: limit + 1,
      }),
      this.prisma.materialItem.count({
        where: this.stripCursor(where),
      }),
    ]);

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    const nextCursor = hasMore && last ? encodePinnedCursor(last) : null;

    return {
      items: slice.map((r) => this.toDTO(r)),
      nextCursor,
      total,
    };
  }

  async create(
    userId: string,
    input: CreateMaterialInput,
  ): Promise<MaterialItemDTO> {
    if (!input.title?.trim()) {
      throw new BadRequestException({
        error: { code: ERROR_CODES.VALIDATION_FAILED, message: "title is required" },
      });
    }
    if (!VALID_KINDS.includes(input.kind)) {
      throw new BadRequestException({
        error: { code: ERROR_CODES.VALIDATION_FAILED, message: "invalid kind" },
      });
    }
    if (input.workId) await this.assertWorkOwned(userId, input.workId);

    const created = await this.prisma.materialItem.create({
      data: {
        id: newId("mat"),
        userId,
        workId: input.workId ?? null,
        kind: input.kind,
        title: input.title.trim().slice(0, 200),
        content: (input.content ?? "").slice(0, 5000),
        tags: input.tags ?? [],
      },
      include: { work: { select: { id: true, title: true } } },
    });
    return this.toDTO(created);
  }

  async update(
    userId: string,
    id: string,
    input: UpdateMaterialInput,
  ): Promise<MaterialItemDTO> {
    const existing = await this.prisma.materialItem.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.MATERIAL_NOT_FOUND,
          message: "material not found",
        },
      });
    }
    if (input.workId !== undefined && input.workId !== null) {
      await this.assertWorkOwned(userId, input.workId);
    }
    if (input.kind && !VALID_KINDS.includes(input.kind)) {
      throw new BadRequestException({
        error: { code: ERROR_CODES.VALIDATION_FAILED, message: "invalid kind" },
      });
    }

    const updated = await this.prisma.materialItem.update({
      where: { id },
      data: {
        workId: input.workId === undefined ? undefined : input.workId,
        kind: input.kind,
        title: input.title?.trim().slice(0, 200),
        content: input.content?.slice(0, 5000),
        tags: input.tags,
        pinned: input.pinned,
      },
      include: { work: { select: { id: true, title: true } } },
    });
    return this.toDTO(updated);
  }

  async remove(userId: string, id: string): Promise<void> {
    const r = await this.prisma.materialItem.deleteMany({
      where: { id, userId },
    });
    if (r.count === 0) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.MATERIAL_NOT_FOUND,
          message: "material not found",
        },
      });
    }
  }

  // ---------------------------------------------------------------------------
  private toDTO(row: MaterialWithWork): MaterialItemDTO {
    return {
      id: row.id,
      workId: row.workId,
      workTitle: row.work?.title ?? null,
      kind: row.kind as MaterialKind,
      title: row.title,
      content: row.content,
      tags: row.tags,
      usageCount: row.usageCount,
      pinned: row.pinned,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async assertWorkOwned(userId: string, workId: string) {
    const work = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!work) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.WORK_NOT_FOUND,
          message: "work not found",
        },
      });
    }
  }

  private stripCursor(where: Record<string, unknown>): Record<string, unknown> {
    const { OR, AND, ...rest } = where as {
      OR?: unknown;
      AND?: unknown;
      [k: string]: unknown;
    };
    if (AND && Array.isArray(AND) && AND.length === 2) {
      const [searchPart] = AND as Array<{ OR?: unknown }>;
      if (searchPart && searchPart.OR) {
        return { ...rest, OR: searchPart.OR };
      }
      return rest;
    }
    if (OR) {
      const arr = OR as Array<Record<string, unknown>>;
      const isCursorOnly = arr.every((c) =>
        Object.keys(c).every((k) => k === "createdAt" || k === "id"),
      );
      if (isCursorOnly) return rest;
      return { ...rest, OR };
    }
    return rest;
  }
}
