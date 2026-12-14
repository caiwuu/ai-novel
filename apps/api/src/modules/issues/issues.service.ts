import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import {
  ERROR_CODES,
  type ConsistencyIssueDTO,
  type IssueLevel,
  type IssueScope,
  type ListIssuesQuery,
  type UpdateIssueInput,
} from "@ai-novel/shared";

@Injectable()
export class IssuesService {
  constructor(private readonly prisma: PrismaService) {}

  async listByWork(
    userId: string,
    workId: string,
    q: ListIssuesQuery,
  ): Promise<ConsistencyIssueDTO[]> {
    await this.assertWorkOwner(userId, workId);
    const where: Record<string, unknown> = { workId };
    if (q.level) where.level = q.level;
    if (q.scope) where.scope = q.scope;
    // 按具体对象过滤（某个角色 / 某条世界规则）。没有它的话调用方只能拉回
    // 200 条上限的全量再自己筛，超出上限的那部分会静默消失
    if (q.scopeId) where.scopeId = q.scopeId;
    if (q.resolved !== undefined) {
      where.resolvedAt = q.resolved ? { not: null } : null;
    }
    if (q.chapterId) {
      // chapterId 过滤：scope=chapter 直查，其他 scope 查 chapterRefs 包含
      where.OR = [
        { scope: "chapter", scopeId: q.chapterId },
        { chapterRefs: { has: q.chapterId } },
      ];
    }
    // level 是 String 列，DB 的 asc 是字典序（high → low → mid），把 low 排到了 mid 前面。
    // 先按时间取最近 200 条，再在内存里按真正的严重度排序。
    const rows = await this.prisma.consistencyIssue.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
      take: 200,
    });
    const weight = (level: string): number =>
      level === "high" ? 0 : level === "mid" ? 1 : 2;
    rows.sort((a, b) => weight(a.level) - weight(b.level));
    return rows.map((r) => this.toDto(r));
  }

  async update(
    userId: string,
    id: string,
    input: UpdateIssueInput,
  ): Promise<ConsistencyIssueDTO> {
    const issue = await this.prisma.consistencyIssue.findUnique({
      where: { id },
      include: { work: { select: { userId: true } } },
    });
    if (!issue) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.ISSUE_NOT_FOUND, message: `Issue ${id} not found` },
      });
    }
    if (issue.work.userId !== userId) {
      throw new ForbiddenException({
        error: { code: ERROR_CODES.FORBIDDEN, message: "Cross-tenant access" },
      });
    }
    const updated = await this.prisma.consistencyIssue.update({
      where: { id },
      data: {
        resolvedAt: input.resolved ? new Date() : null,
        resolvedBy: input.resolved ? "user" : null,
      },
    });
    return this.toDto(updated);
  }

  // -----------------------------------------------------------------------

  private async assertWorkOwner(userId: string, workId: string) {
    const w = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!w) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.WORK_NOT_FOUND, message: `Work ${workId} not found` },
      });
    }
  }

  private toDto(r: {
    id: string;
    workId: string;
    scope: string;
    scopeId: string;
    level: string;
    category: string;
    title: string;
    chapterRefs: string[];
    detail: string | null;
    fix: string | null;
    taskId: string | null;
    resolvedAt: Date | null;
    resolvedBy: string | null;
    createdAt: Date;
  }): ConsistencyIssueDTO {
    return {
      id: r.id,
      workId: r.workId,
      scope: r.scope as IssueScope,
      scopeId: r.scopeId,
      level: r.level as IssueLevel,
      category: r.category as ConsistencyIssueDTO["category"],
      title: r.title,
      chapterRefs: r.chapterRefs,
      detail: r.detail,
      fix: r.fix,
      taskId: r.taskId,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolvedBy: (r.resolvedBy as ConsistencyIssueDTO["resolvedBy"]) ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }
}
