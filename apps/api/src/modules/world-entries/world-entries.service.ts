import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";
import type {
  WorldCategory,
  WorldEntrySummary,
} from "@ai-novel/shared";
import type { WorldEntry } from "@prisma/client";
import type {
  CreateWorldEntryDto,
  UpdateWorldEntryDto,
} from "./dto";

@Injectable()
export class WorldEntriesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, workId: string): Promise<WorldEntrySummary[]> {
    await this.assertWork(userId, workId);
    const rows = await this.prisma.worldEntry.findMany({
      where: { workId },
      orderBy: [{ category: "asc" }, { createdAt: "asc" }],
    });
    return rows.map(toSummary);
  }

  async create(
    userId: string,
    workId: string,
    dto: CreateWorldEntryDto,
  ): Promise<WorldEntrySummary> {
    await this.assertWork(userId, workId);
    const row = await this.prisma.worldEntry.create({
      data: {
        id: newId("we"),
        workId,
        userId,
        category: dto.category,
        title: dto.title,
        summary: dto.summary,
        desc: dto.desc,
        rules: dto.rules ?? [],
        pinned: dto.pinned ?? false,
        forbidden: dto.forbidden ?? false,
        timelineYear: dto.timelineYear?.trim() || null,
      },
    });
    return toSummary(row);
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateWorldEntryDto,
  ): Promise<WorldEntrySummary> {
    const existing = await this.assertOwned(userId, id);
    const row = await this.prisma.worldEntry.update({
      where: { id: existing.id },
      data: dto,
    });
    return toSummary(row);
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.assertOwned(userId, id);
    await this.prisma.worldEntry.delete({ where: { id: existing.id } });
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

  private async assertOwned(userId: string, id: string): Promise<WorldEntry> {
    const row = await this.prisma.worldEntry.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException({
        code: "WORLD_ENTRY_NOT_FOUND",
        message: "世界规则不存在",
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

function toSummary(row: WorldEntry): WorldEntrySummary {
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
