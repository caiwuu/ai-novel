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
import { escapeLike } from "../../common/like-escape";
import { newId } from "../../common/ulid";
import {
  ERROR_CODES,
  type ApplyWorldTemplateInput,
  type ApplyWorldTemplateResponse,
  type CreateWorldTemplateInput,
  type CrossWorkWorldEntryItem,
  type CrossWorkWorldEntryQuery,
  type CursorPage,
  type UpdateWorldTemplateInput,
  type WorldCategory,
  type WorldEntrySummary,
  type WorldTemplateDTO,
} from "@ai-novel/shared";
import type { WorldEntry, WorldTemplate } from "@prisma/client";

@Injectable()
export class CrossWorldService {
  constructor(private readonly prisma: PrismaService) {}

  // -------------------------------------------------------------------------
  // GET /users/me/world-entries
  // -------------------------------------------------------------------------
  async listEntries(
    userId: string,
    q: CrossWorkWorldEntryQuery,
  ): Promise<CursorPage<CrossWorkWorldEntryItem>> {
    const limit = Math.min(Math.max(q.limit ?? 60, 1), 200);
    const where: Record<string, unknown> = { userId };
    if (q.workId) where.workId = q.workId;
    if (q.category) where.category = q.category;
    if (q.flag === "pinned") where.pinned = true;
    if (q.flag === "forbidden") where.forbidden = true;
    const term = q.q?.trim();
    const searchOR = term
      ? [
          { title: { contains: escapeLike(term), mode: "insensitive" as const } },
          {
            summary: { contains: escapeLike(term), mode: "insensitive" as const },
          },
          { desc: { contains: escapeLike(term), mode: "insensitive" as const } },
        ]
      : null;
    const cursor = decodePinnedCursor(q.cursor);
    const cursorOR = cursor ? pinnedCursorFilter(cursor) : null;
    // 两组 OR 必须用 AND 串起来，否则游标条件会被搜索条件"或"掉
    if (searchOR && cursorOR) where.AND = [{ OR: searchOR }, { OR: cursorOR }];
    else if (searchOR) where.OR = searchOR;
    else if (cursorOR) where.OR = cursorOR;

    const rows = await this.prisma.worldEntry.findMany({
      where: { ...where, work: { deletedAt: null } },
      orderBy: [{ pinned: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore
      ? encodePinnedCursor(slice[slice.length - 1])
      : null;

    const workIds = Array.from(new Set(slice.map((r) => r.workId)));
    const ids = slice.map((r) => r.id);
    const [works, chCounts] = await Promise.all([
      workIds.length
        ? this.prisma.work.findMany({
            where: { id: { in: workIds } },
            select: { id: true, title: true, coverColor: true },
          })
        : Promise.resolve([]),
      ids.length
        ? this.prisma.worldEntryChapter.groupBy({
            by: ["entryId"],
            where: { entryId: { in: ids } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
    ]);
    const workMap = new Map(works.map((w) => [w.id, w]));
    const chMap = new Map(chCounts.map((c) => [c.entryId, c._count._all]));

    return {
      items: slice.map((row) => {
        const w = workMap.get(row.workId);
        return {
          ...summary(row),
          workTitle: w?.title ?? "(未知作品)",
          workCoverColor: w?.coverColor ?? "#a8acb6",
          usedInChapterCount: chMap.get(row.id) ?? 0,
        };
      }),
      nextCursor,
    };
  }

  // -------------------------------------------------------------------------
  // GET /world-templates
  // -------------------------------------------------------------------------
  async listTemplates(userId: string): Promise<WorldTemplateDTO[]> {
    const tpls = await this.prisma.worldTemplate.findMany({
      where: { userId },
      orderBy: [{ createdAt: "desc" }],
    });
    if (!tpls.length) return [];
    const allIds = Array.from(new Set(tpls.flatMap((t) => t.entryIds)));
    const entries = allIds.length
      ? await this.prisma.worldEntry.findMany({
          where: { id: { in: allIds }, userId },
          select: { id: true, title: true },
        })
      : [];
    const entryMap = new Map(entries.map((e) => [e.id, e.title]));
    return tpls.map((t) => toTemplateDTO(t, entryMap));
  }

  // -------------------------------------------------------------------------
  // POST /world-templates
  // -------------------------------------------------------------------------
  async createTemplate(
    userId: string,
    input: CreateWorldTemplateInput,
  ): Promise<WorldTemplateDTO> {
    if (!input.name?.trim()) {
      throw new BadRequestException({
        error: { code: ERROR_CODES.VALIDATION_FAILED, message: "name is required" },
      });
    }
    // 校验 entryIds 都属于该 user
    if (input.entryIds.length) {
      const owned = await this.prisma.worldEntry.findMany({
        where: { id: { in: input.entryIds }, userId },
        select: { id: true },
      });
      if (owned.length !== input.entryIds.length) {
        throw new BadRequestException({
          error: {
            code: ERROR_CODES.VALIDATION_FAILED,
            message: "some entryIds are not owned",
          },
        });
      }
    }
    const tpl = await this.prisma.worldTemplate.create({
      data: {
        id: newId("wt"),
        userId,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        category: input.category,
        entryIds: input.entryIds,
      },
    });
    const entries = await this.prisma.worldEntry.findMany({
      where: { id: { in: tpl.entryIds }, userId },
      select: { id: true, title: true },
    });
    const entryMap = new Map(entries.map((e) => [e.id, e.title]));
    return toTemplateDTO(tpl, entryMap);
  }

  // -------------------------------------------------------------------------
  // PATCH /world-templates/:id
  // -------------------------------------------------------------------------
  async updateTemplate(
    userId: string,
    id: string,
    input: UpdateWorldTemplateInput,
  ): Promise<WorldTemplateDTO> {
    const tpl = await this.prisma.worldTemplate.findFirst({
      where: { id, userId },
    });
    if (!tpl) {
      throw new NotFoundException({
        error: { code: "WORLD_TEMPLATE_NOT_FOUND", message: "模板不存在" },
      });
    }
    if (input.entryIds) {
      const owned = await this.prisma.worldEntry.findMany({
        where: { id: { in: input.entryIds }, userId },
        select: { id: true },
      });
      if (owned.length !== input.entryIds.length) {
        throw new BadRequestException({
          error: {
            code: ERROR_CODES.VALIDATION_FAILED,
            message: "some entryIds are not owned",
          },
        });
      }
    }
    const updated = await this.prisma.worldTemplate.update({
      where: { id },
      data: {
        name: input.name?.trim() ?? undefined,
        description:
          input.description === undefined
            ? undefined
            : input.description?.trim() || null,
        entryIds: input.entryIds,
      },
    });
    const entries = await this.prisma.worldEntry.findMany({
      where: { id: { in: updated.entryIds }, userId },
      select: { id: true, title: true },
    });
    const entryMap = new Map(entries.map((e) => [e.id, e.title]));
    return toTemplateDTO(updated, entryMap);
  }

  // -------------------------------------------------------------------------
  // DELETE /world-templates/:id
  // -------------------------------------------------------------------------
  async removeTemplate(userId: string, id: string): Promise<void> {
    const tpl = await this.prisma.worldTemplate.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!tpl) {
      throw new NotFoundException({
        error: { code: "WORLD_TEMPLATE_NOT_FOUND", message: "模板不存在" },
      });
    }
    await this.prisma.worldTemplate.delete({ where: { id } });
  }

  // -------------------------------------------------------------------------
  // POST /world-templates/:id/apply — 把模板应用到目标作品
  // -------------------------------------------------------------------------
  async applyTemplate(
    userId: string,
    id: string,
    input: ApplyWorldTemplateInput,
  ): Promise<ApplyWorldTemplateResponse> {
    const tpl = await this.prisma.worldTemplate.findFirst({
      where: { id, userId },
    });
    if (!tpl) {
      throw new NotFoundException({
        error: { code: "WORLD_TEMPLATE_NOT_FOUND", message: "模板不存在" },
      });
    }
    const work = await this.prisma.work.findFirst({
      where: { id: input.targetWorkId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!work) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.WORK_NOT_FOUND, message: "目标作品不存在" },
      });
    }
    const sourceEntries = tpl.entryIds.length
      ? await this.prisma.worldEntry.findMany({
          where: { id: { in: tpl.entryIds }, userId },
        })
      : [];
    const created: string[] = [];
    const skippedTitles: string[] = [];
    await this.prisma.$transaction(async (tx) => {
      // 同一作品里已有同分类同名的设定就跳过：模板重复应用（或应用回源作品）不该造出一堆双胞胎条目
      const existing = await tx.worldEntry.findMany({
        where: { workId: work.id },
        select: { category: true, title: true },
      });
      const have = new Set(existing.map((x) => `${x.category}\u0000${x.title.trim()}`));
      for (const e of sourceEntries) {
        const key = `${e.category}\u0000${e.title.trim()}`;
        if (have.has(key)) {
          skippedTitles.push(e.title);
          continue;
        }
        have.add(key);
        const newEntryId = newId("we");
        await tx.worldEntry.create({
          data: {
            id: newEntryId,
            workId: work.id,
            userId,
            category: e.category,
            title: e.title,
            summary: e.summary,
            desc: e.desc,
            rules: e.rules,
            pinned: e.pinned,
            forbidden: e.forbidden,
            timelineYear: e.timelineYear,
          },
        });
        created.push(newEntryId);
      }
    });
    return { createdEntryIds: created, skippedTitles };
  }
}

function summary(row: WorldEntry): WorldEntrySummary {
  return {
    id: row.id,
    workId: row.workId,
    category: row.category as WorldCategory,
    title: row.title,
    summary: row.summary,
    desc: row.desc,
    rules: row.rules,
    pinned: row.pinned,
    forbidden: row.forbidden,
    timelineYear: row.timelineYear,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toTemplateDTO(
  tpl: WorldTemplate,
  entryTitles: Map<string, string>,
): WorldTemplateDTO {
  return {
    id: tpl.id,
    name: tpl.name,
    description: tpl.description,
    category: tpl.category as WorldCategory,
    entryIds: tpl.entryIds,
    entryTitles: tpl.entryIds.map(
      (id) => entryTitles.get(id) ?? "(已删除条目)",
    ),
    createdAt: tpl.createdAt.toISOString(),
    updatedAt: tpl.updatedAt.toISOString(),
  };
}
