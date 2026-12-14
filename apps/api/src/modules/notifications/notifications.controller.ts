import { Controller, Get, Param, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import type {
  ListNotificationsResponse,
  NotificationCategory,
  NotificationDTO,
} from "@ai-novel/shared";
import { NotificationsService } from "./notifications.service";
import { getTenant } from "../../common/tenant-context";

@Controller("notifications")
export class NotificationsController {
  constructor(private readonly svc: NotificationsService) {}

  @Get()
  async list(
    @Req() req: Request,
    @Query("cursor") cursor?: string,
    @Query("category") category?: string,
    @Query("limit") limitRaw?: string,
  ): Promise<ListNotificationsResponse> {
    const { userId } = getTenant(req);
    const limit = limitRaw ? Number(limitRaw) : undefined;
    return this.svc.list(userId, {
      cursor,
      category: category as NotificationCategory | undefined,
      limit,
    });
  }

  @Post(":id/read")
  async markRead(
    @Req() req: Request,
    @Param("id") id: string,
  ): Promise<NotificationDTO> {
    const { userId } = getTenant(req);
    return this.svc.markRead(userId, id);
  }

  @Post("read-all")
  async markAllRead(@Req() req: Request): Promise<{ updated: number }> {
    const { userId } = getTenant(req);
    return this.svc.markAllRead(userId);
  }
}
