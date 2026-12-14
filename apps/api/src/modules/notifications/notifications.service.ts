import { Injectable, NotFoundException } from "@nestjs/common";
import type {
  ListNotificationsResponse,
  NotificationCategory,
  NotificationDTO,
} from "@ai-novel/shared";
import { ERROR_CODES } from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";

const PAGE_SIZE_DEFAULT = 30;
const PAGE_SIZE_MAX = 100;

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    opts: {
      cursor?: string;
      category?: NotificationCategory;
      limit?: number;
    },
  ): Promise<ListNotificationsResponse> {
    const limit = Math.min(
      PAGE_SIZE_MAX,
      Math.max(1, opts.limit ?? PAGE_SIZE_DEFAULT),
    );
    const items = await this.prisma.notification.findMany({
      where: {
        userId,
        ...(opts.category ? { category: opts.category } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      ...(opts.cursor
        ? {
            cursor: { id: opts.cursor },
            skip: 1,
          }
        : {}),
    });
    const hasMore = items.length > limit;
    if (hasMore) items.pop();

    const unreadCount = await this.prisma.notification.count({
      where: { userId, readAt: null },
    });

    return {
      items: items.map(mapToDTO),
      unreadCount,
      nextCursor: hasMore ? items[items.length - 1].id : null,
    };
  }

  async markRead(userId: string, id: string): Promise<NotificationDTO> {
    const n = await this.prisma.notification.findFirst({
      where: { id, userId },
    });
    if (!n) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.VALIDATION_FAILED, message: "Notification not found" },
      });
    }
    if (!n.readAt) {
      await this.prisma.notification.update({
        where: { id },
        data: { readAt: new Date() },
      });
    }
    const fresh = await this.prisma.notification.findUnique({ where: { id } });
    return mapToDTO(fresh!);
  }

  async markAllRead(userId: string): Promise<{ updated: number }> {
    const r = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: r.count };
  }

  /**
   * 内部 helper：在其他模块（Export / Analyze）完成后给用户发通知。
   * 用 ulid 自带前缀避免和 ExportTask.id 撞键。
   */
  async create(input: {
    userId: string;
    category: NotificationCategory;
    title: string;
    summary?: string | null;
    link?: string | null;
    refTaskId?: string | null;
  }): Promise<void> {
    const { newId } = await import("../../common/ulid");
    await this.prisma.notification.create({
      data: {
        id: newId("n"),
        userId: input.userId,
        category: input.category,
        title: input.title,
        summary: input.summary ?? null,
        link: input.link ?? null,
        refTaskId: input.refTaskId ?? null,
      },
    });
  }
}

function mapToDTO(n: {
  id: string;
  category: string;
  title: string;
  summary: string | null;
  link: string | null;
  refTaskId: string | null;
  readAt: Date | null;
  createdAt: Date;
}): NotificationDTO {
  return {
    id: n.id,
    category: n.category as NotificationCategory,
    title: n.title,
    summary: n.summary,
    link: n.link,
    refTaskId: n.refTaskId,
    readAt: n.readAt?.toISOString() ?? null,
    createdAt: n.createdAt.toISOString(),
  };
}
