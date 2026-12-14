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
  type CreateInspirationInput,
  type InspirationItemDTO,
  type InspirationKind,
  type InspirationListQuery,
  type InspirationListResponse,
  type InspirationSource,
  type UpdateInspirationInput,
} from "@ai-novel/shared";
import type { InspirationItem } from "@prisma/client";

const VALID_KINDS: InspirationKind[] = [
  "opening",
  "event",
  "villain",
  "supporting",
  "punchline",
  "twist",
  "custom",
];
const VALID_SOURCES: InspirationSource[] = ["ai", "manual", "selection"];

type InspirationWithWork = InspirationItem & {
  work: { id: string; title: string } | null;
};

@Injectable()
export class InspirationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    q: InspirationListQuery,
  ): Promise<InspirationListResponse> {
    const limit = Math.min(Math.max(q.limit ?? 30, 1), 100);
    const where: Record<string, unknown> = { userId };
    if (q.kind) where.kind = q.kind;
    if (q.workId === "global") where.workId = null;
    else if (q.workId) where.workId = q.workId;
    if (q.pinnedOnly) where.pinned = true;
    if (q.status) where.status = q.status;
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
      // 兼容 q 已用 OR 的情况
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: cursorOR }];
        delete where.OR;
      } else {
        where.OR = cursorOR;
      }
    }

    const [rows, total] = await Promise.all([
      this.prisma.inspirationItem.findMany({
        where,
        include: { work: { select: { id: true, title: true } } },
        orderBy: [
          { pinned: "desc" },
          { createdAt: "desc" },
          { id: "desc" },
        ],
        take: limit + 1,
      }),
      this.prisma.inspirationItem.count({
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
    input: CreateInspirationInput,
  ): Promise<InspirationItemDTO> {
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
    const source: InspirationSource = input.source ?? "manual";
    if (!VALID_SOURCES.includes(source)) {
      throw new BadRequestException({
        error: { code: ERROR_CODES.VALIDATION_FAILED, message: "invalid source" },
      });
    }
    if (input.workId) await this.assertWorkOwned(userId, input.workId);

    const created = await this.prisma.inspirationItem.create({
      data: {
        id: newId("ins"),
        userId,
        workId: input.workId ?? null,
        kind: input.kind,
        title: input.title.trim().slice(0, 200),
        content: (input.content ?? "").slice(0, 5000),
        tags: input.tags ?? [],
        source,
        sourceTaskId: input.sourceTaskId ?? null,
      },
      include: { work: { select: { id: true, title: true } } },
    });
    return this.toDTO(created);
  }

  async update(
    userId: string,
    id: string,
    input: UpdateInspirationInput,
  ): Promise<InspirationItemDTO> {
    const existing = await this.prisma.inspirationItem.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.INSPIRATION_NOT_FOUND,
          message: "inspiration not found",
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

    const updated = await this.prisma.inspirationItem.update({
      where: { id },
      data: {
        workId: input.workId === undefined ? undefined : input.workId,
        kind: input.kind,
        title: input.title?.trim().slice(0, 200),
        content: input.content?.slice(0, 5000),
        tags: input.tags,
        pinned: input.pinned,
        status: input.status,
      },
      include: { work: { select: { id: true, title: true } } },
    });
    return this.toDTO(updated);
  }

  /** C.1 标记已用：status=used + 记录插入的章节 */
  async markUsed(
    userId: string,
    id: string,
    chapterId: string,
  ): Promise<InspirationItemDTO> {
    const existing = await this.prisma.inspirationItem.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.INSPIRATION_NOT_FOUND,
          message: "inspiration not found",
        },
      });
    }
    const ids = new Set(existing.usedInChapterIds);
    ids.add(chapterId);
    const updated = await this.prisma.inspirationItem.update({
      where: { id },
      data: { status: "used", usedInChapterIds: [...ids] },
      include: { work: { select: { id: true, title: true } } },
    });
    return this.toDTO(updated);
  }

  async remove(userId: string, id: string): Promise<void> {
    const r = await this.prisma.inspirationItem.deleteMany({
      where: { id, userId },
    });
    if (r.count === 0) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.INSPIRATION_NOT_FOUND,
          message: "inspiration not found",
        },
      });
    }
  }

  // ---------------------------------------------------------------------------
  private toDTO(row: InspirationWithWork): InspirationItemDTO {
    return {
      id: row.id,
      workId: row.workId,
      workTitle: row.work?.title ?? null,
      kind: row.kind as InspirationKind,
      title: row.title,
      content: row.content,
      tags: row.tags,
      source: row.source as InspirationSource,
      sourceTaskId: row.sourceTaskId,
      pinned: row.pinned,
      status: row.status as InspirationItemDTO["status"],
      usedInChapterIds: row.usedInChapterIds,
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

  /** 去掉 cursor 相关条件用于 count */
  private stripCursor(where: Record<string, unknown>): Record<string, unknown> {
    const { OR, AND, ...rest } = where as {
      OR?: unknown;
      AND?: unknown;
      [k: string]: unknown;
    };
    // 注意：q.q 也用了 OR，所以只能在 cursor 与 search 都不存在时直接走 rest；
    // 我们这里采用更稳的策略：搜索时 cursor 转入 AND，所以 AND 需要保留搜索 OR
    // 但是 count 不需要分页，所以直接丢掉 cursor 即可。
    // 简化：复制原 where，然后把 OR/AND 还原为搜索条件
    if (AND && Array.isArray(AND) && AND.length === 2) {
      // 第一个是搜索 OR，第二个是 cursor OR
      const [searchPart] = AND as Array<{ OR?: unknown }>;
      if (searchPart && searchPart.OR) {
        return { ...rest, OR: searchPart.OR };
      }
      return rest;
    }
    if (OR) {
      // 可能是搜索 OR（保留）也可能是 cursor OR（丢弃）
      // 通过查看是否含 createdAt 字段判断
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
