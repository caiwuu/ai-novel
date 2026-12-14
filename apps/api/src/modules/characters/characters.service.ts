import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";
import type {
  CharacterRoleType,
  CharacterSummary,
} from "@ai-novel/shared";
import type { Character } from "@prisma/client";
import type { CreateCharacterDto, UpdateCharacterDto } from "./dto";

@Injectable()
export class CharactersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, workId: string): Promise<CharacterSummary[]> {
    await this.assertWork(userId, workId);
    const rows = await this.prisma.character.findMany({
      where: { workId },
      orderBy: [{ roleType: "asc" }, { createdAt: "asc" }],
    });
    return rows.map(toSummary);
  }

  async create(
    userId: string,
    workId: string,
    dto: CreateCharacterDto,
  ): Promise<CharacterSummary> {
    await this.assertWork(userId, workId);
    const row = await this.prisma.character.create({
      data: {
        id: newId("ch"),
        workId,
        userId,
        name: dto.name,
        roleType: dto.roleType ?? "other",
        aliases: dto.aliases ?? [],
        age: dto.age,
        intro: dto.intro,
        desire: dto.desire,
        flaw: dto.flaw,
        arc: dto.arc,
        gradient: dto.gradient,
        tagColor: dto.tagColor,
      },
    });
    return toSummary(row);
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateCharacterDto,
  ): Promise<CharacterSummary> {
    const existing = await this.assertOwned(userId, id);
    const { arcTrackedByAi, ...fields } = dto;
    const touchesArc =
      fields.arcStage !== undefined ||
      fields.arcProgress !== undefined ||
      fields.currentEmotion !== undefined ||
      fields.recentChange !== undefined;
    const row = await this.prisma.character.update({
      where: { id: existing.id },
      data: {
        ...fields,
        // 手改弧线 = 作者接管；显式交还 = 清锁（同时提交时以交还为准）
        ...(arcTrackedByAi ? { arcEditedAt: null } : touchesArc ? { arcEditedAt: new Date() } : {}),
      },
    });
    return toSummary(row);
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.assertOwned(userId, id);
    await this.prisma.character.delete({ where: { id: existing.id } });
  }

  // ---- helpers ----

  /**
   * C5.4 出场记录：按章列出该角色的出场（CharacterAppearance 由正文
   * 保存时的文本匹配自动维护），按章节 order 排序。
   */
  async appearances(userId: string, characterId: string) {
    const ch = await this.prisma.character.findUnique({
      where: { id: characterId },
      select: { id: true, userId: true },
    });
    if (!ch) {
      throw new NotFoundException({
        code: "CHARACTER_NOT_FOUND",
        message: "角色不存在",
      });
    }
    if (ch.userId !== userId) {
      throw new ForbiddenException({ code: "FORBIDDEN", message: "无权访问" });
    }
    const rows = await this.prisma.characterAppearance.findMany({
      where: {
        characterId,
        chapter: { deletedAt: null, work: { deletedAt: null } },
      },
      include: {
        chapter: {
          select: { id: true, number: true, title: true, status: true, order: true },
        },
      },
    });
    return rows
      .sort((a, b) => a.chapter.order - b.chapter.order)
      .map((r) => ({
        chapterId: r.chapter.id,
        number: r.chapter.number,
        title: r.chapter.title,
        status: r.chapter.status,
        count: r.count,
      }));
  }

  // ===== C4.3-C4.5 人物关系 =====

  async listRelations(userId: string, workId: string) {
    await this.assertWork(userId, workId);
    const rows = await this.prisma.characterRelation.findMany({
      where: { workId },
      include: {
        from: { select: { name: true } },
        to: { select: { name: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => ({
      id: r.id,
      workId: r.workId,
      fromId: r.fromId,
      fromName: r.from.name,
      toId: r.toId,
      toName: r.to.name,
      type: r.type,
      visible: r.visible,
      note: r.note,
    }));
  }

  async createRelation(
    userId: string,
    workId: string,
    dto: { fromId: string; toId: string; type: string; visible?: boolean; note?: string },
  ) {
    await this.assertWork(userId, workId);
    if (dto.fromId === dto.toId) {
      throw new BadRequestException({
        error: { code: "VALIDATION_FAILED", message: "不能与自己建立关系" },
      });
    }
    // 这个路由的 @Body() 是裸类型不是 DTO class，全局 ValidationPipe 不生效，
    // 所以 type 缺失会直接把 .trim() 打成 500；超长也只是静默截断而不是报错
    const type = typeof dto.type === "string" ? dto.type.trim() : "";
    if (type.length === 0 || type.length > 20) {
      throw new BadRequestException({
        error: {
          code: "VALIDATION_FAILED",
          message: "关系类型需为 1-20 个字",
        },
      });
    }
    const chars = await this.prisma.character.findMany({
      where: { id: { in: [dto.fromId, dto.toId] }, workId },
      select: { id: true },
    });
    if (chars.length !== 2) {
      throw new NotFoundException({
        code: "CHARACTER_NOT_FOUND",
        message: "角色不存在或不属于该作品",
      });
    }
    const row = await this.prisma.characterRelation.create({
      data: {
        id: newId("rel"),
        workId,
        fromId: dto.fromId,
        toId: dto.toId,
        type,
        visible: dto.visible ?? true,
        note: dto.note?.trim() || null,
      },
      include: {
        from: { select: { name: true } },
        to: { select: { name: true } },
      },
    });
    return {
      id: row.id,
      workId: row.workId,
      fromId: row.fromId,
      fromName: row.from.name,
      toId: row.toId,
      toName: row.to.name,
      type: row.type,
      visible: row.visible,
      note: row.note,
    };
  }

  async removeRelation(userId: string, id: string): Promise<void> {
    const row = await this.prisma.characterRelation.findUnique({
      where: { id },
      include: { work: { select: { userId: true } } },
    });
    if (!row) {
      throw new NotFoundException({
        code: "RELATION_NOT_FOUND",
        message: "关系不存在",
      });
    }
    if (row.work.userId !== userId) {
      throw new ForbiddenException({ code: "FORBIDDEN", message: "无权访问" });
    }
    await this.prisma.characterRelation.delete({ where: { id } });
  }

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

  private async assertOwned(userId: string, id: string): Promise<Character> {
    const row = await this.prisma.character.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException({
        code: "CHARACTER_NOT_FOUND",
        message: "角色不存在",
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

function toSummary(row: Character): CharacterSummary {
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
    recentChange: row.recentChange,
    arcEditedAt: row.arcEditedAt ? row.arcEditedAt.toISOString() : null,
    arcAsOfChapter: row.arcAsOfChapter,
    updatedAt: row.updatedAt.toISOString(),
  };
}
