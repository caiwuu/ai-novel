import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { cursorFilter, decodeCursor, encodeCursor } from "../../common/cursor";
import { escapeLike } from "../../common/like-escape";
import { newId } from "../../common/ulid";
import {
  ERROR_CODES,
  type CharacterRoleType,
  type CharacterSummary,
  type CloneCharacterInput,
  type CrossWorkCharacterItem,
  type CrossWorkCharacterQuery,
  type CursorPage,
} from "@ai-novel/shared";
import type { Character } from "@prisma/client";

@Injectable()
export class CrossCharacterService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    q: CrossWorkCharacterQuery,
  ): Promise<CursorPage<CrossWorkCharacterItem>> {
    const limit = Math.min(Math.max(q.limit ?? 60, 1), 200);
    const where: Record<string, unknown> = { userId };
    if (q.workId) where.workId = q.workId;
    if (q.roleType) where.roleType = q.roleType;
    const term = q.q?.trim();
    const searchOR = term
      ? [
          { name: { contains: escapeLike(term), mode: "insensitive" as const } },
          { intro: { contains: escapeLike(term), mode: "insensitive" as const } },
          { aliases: { has: term } },
        ]
      : null;
    const cursor = decodeCursor(q.cursor);
    const cursorOR = cursor ? cursorFilter(cursor) : null;
    // 搜索与游标各自是一组 OR，必须用 AND 串起来，否则游标条件会被搜索条件"或"掉
    if (searchOR && cursorOR) where.AND = [{ OR: searchOR }, { OR: cursorOR }];
    else if (searchOR) where.OR = searchOR;
    else if (cursorOR) where.OR = cursorOR;
    const rows = await this.prisma.character.findMany({
      where: {
        ...where,
        work: { deletedAt: null },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? encodeCursor(slice[slice.length - 1]) : null;

    // 一次性拉相关 work / appearances / issues
    const workIds = Array.from(new Set(slice.map((r) => r.workId)));
    const ids = slice.map((r) => r.id);

    const [works, appearances, issues] = await Promise.all([
      workIds.length
        ? this.prisma.work.findMany({
            where: { id: { in: workIds } },
            select: { id: true, title: true, coverColor: true },
          })
        : Promise.resolve([]),
      ids.length
        ? this.prisma.characterAppearance.groupBy({
            by: ["characterId"],
            where: { characterId: { in: ids } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      ids.length
        ? this.prisma.consistencyIssue.findMany({
            where: {
              scope: "character",
              scopeId: { in: ids },
              resolvedAt: null,
            },
            select: { scopeId: true, level: true },
          })
        : Promise.resolve([]),
    ]);

    const workMap = new Map(works.map((w) => [w.id, w]));
    const apMap = new Map(
      appearances.map((a) => [a.characterId, a._count._all]),
    );
    type IssueAgg = { high: number; mid: number; low: number };
    const issueMap = new Map<string, IssueAgg>();
    for (const it of issues) {
      const cur = issueMap.get(it.scopeId) ?? { high: 0, mid: 0, low: 0 };
      if (it.level === "high") cur.high += 1;
      else if (it.level === "mid") cur.mid += 1;
      else cur.low += 1;
      issueMap.set(it.scopeId, cur);
    }

    const items: CrossWorkCharacterItem[] = slice.map((row) => {
      const w = workMap.get(row.workId);
      const ag = issueMap.get(row.id);
      let consistencyStatus: CrossWorkCharacterItem["consistencyStatus"] =
        "none";
      if (ag) {
        if (ag.high > 0) consistencyStatus = "danger";
        else if (ag.mid > 0) consistencyStatus = "warn";
        else if (ag.low > 0) consistencyStatus = "warn";
        else consistencyStatus = "ok";
      }
      const unresolvedIssueCount = ag ? ag.high + ag.mid + ag.low : 0;
      return {
        ...summary(row),
        workTitle: w?.title ?? "(未知作品)",
        workCoverColor: w?.coverColor ?? "#a8acb6",
        appearances: apMap.get(row.id) ?? 0,
        unresolvedIssueCount,
        consistencyStatus,
      };
    });
    return { items, nextCursor };
  }

  async compare(
    userId: string,
    ids: string[],
  ): Promise<CrossWorkCharacterItem[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.character.findMany({
      where: { id: { in: ids }, userId },
    });
    const works = await this.prisma.work.findMany({
      where: { id: { in: rows.map((r) => r.workId) } },
      select: { id: true, title: true, coverColor: true },
    });
    const ap = await this.prisma.characterAppearance.groupBy({
      by: ["characterId"],
      where: { characterId: { in: ids } },
      _count: { _all: true },
    });
    const apMap = new Map(ap.map((a) => [a.characterId, a._count._all]));
    const workMap = new Map(works.map((w) => [w.id, w]));
    return rows.map((row) => {
      const w = workMap.get(row.workId);
      return {
        ...summary(row),
        workTitle: w?.title ?? "(未知作品)",
        workCoverColor: w?.coverColor ?? "#a8acb6",
        appearances: apMap.get(row.id) ?? 0,
        unresolvedIssueCount: 0,
        consistencyStatus: "none",
      };
    });
  }

  async clone(
    userId: string,
    sourceId: string,
    input: CloneCharacterInput,
  ): Promise<{ id: string }> {
    const src = await this.prisma.character.findFirst({
      where: { id: sourceId, userId },
    });
    if (!src) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.CHARACTER_NOT_FOUND,
          message: "源角色不存在",
        },
      });
    }
    const target = await this.prisma.work.findFirst({
      where: { id: input.targetWorkId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!target) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.WORK_NOT_FOUND,
          message: "目标作品不存在",
        },
      });
    }
    const newCharId = newId("ch");
    await this.prisma.$transaction(async (tx) => {
      await tx.character.create({
        data: {
          id: newCharId,
          workId: target.id,
          userId,
          name: src.name,
          aliases: src.aliases,
          roleType: src.roleType,
          age: src.age,
          intro: src.intro,
          desire: src.desire,
          flaw: src.flaw,
          arc: src.arc,
          gradient: src.gradient,
          tagColor: src.tagColor,
          // 弧光 / 出场 / 体检状态等不复制
        },
      });
      if (input.includeRelations) {
        // 复制以源角色为 from 或 to 的关系。
        // 但被复制的另一端如果不在目标作品里，关系会断；
        // 一种保守做法：暂只复制源作品内"另一端也参与了"的关系，
        // V1 demo 阶段简单实现：仅复制 from=sourceId 的 outgoing 关系，
        // 目标 to 留同名查找；找不到的跳过。
        const outRels = await tx.characterRelation.findMany({
          where: { fromId: src.id, workId: src.workId },
        });
        for (const r of outRels) {
          const otherSrc = await tx.character.findUnique({
            where: { id: r.toId },
            select: { name: true },
          });
          if (!otherSrc) continue;
          const otherTarget = await tx.character.findFirst({
            where: { workId: target.id, name: otherSrc.name },
            select: { id: true },
          });
          if (!otherTarget) continue;
          await tx.characterRelation.create({
            data: {
              id: newId("cr"),
              workId: target.id,
              fromId: newCharId,
              toId: otherTarget.id,
              type: r.type,
              visible: r.visible,
              note: r.note,
            },
          });
        }
      }
    });
    return { id: newCharId };
  }
}

function summary(row: Character): CharacterSummary {
  return {
    id: row.id,
    workId: row.workId,
    name: row.name,
    aliases: row.aliases,
    roleType: row.roleType as CharacterRoleType,
    age: row.age,
    intro: row.intro,
    desire: row.desire,
    flaw: row.flaw,
    arc: row.arc,
    arcStage: row.arcStage,
    arcProgress: row.arcProgress,
    avatarUrl: row.avatarUrl,
    gradient: row.gradient,
    tagColor: row.tagColor,
    currentEmotion: row.currentEmotion,
    arcEditedAt: row.arcEditedAt ? row.arcEditedAt.toISOString() : null,
    arcAsOfChapter: row.arcAsOfChapter,
    recentChange: row.recentChange,
    updatedAt: row.updatedAt.toISOString(),
  };
}
