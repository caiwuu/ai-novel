import { Body, Controller, Get, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import type { BackupImportResult } from "@ai-novel/shared";
import { getTenant } from "../../common/tenant-context";
import { BackupService } from "./backup.service";

/**
 * A.4.3「数据」：全量 JSON 备份下载 / 导入。
 * 覆盖当前用户全部业务数据（含章节正文 ProseMirror JSON 与场景元信息），
 * 用于单机迁移 / 离线留档。
 */
@Controller("backup")
export class BackupController {
  constructor(private readonly backup: BackupService) {}

  @Get("export")
  async export(@Req() req: Request, @Res() res: Response) {
    const { userId } = getTenant(req);
    const payload = await this.backup.export(userId);
    const day = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="ai-novel-backup-${day}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  }

  /**
   * body 是整份备份 JSON。不走 DTO 校验（结构随版本演进、体积大），由 service 自行校验。
   * 路由级 body 上限见 main.ts（比全局 10mb 大）。
   */
  @Post("import")
  async import(@Req() req: Request, @Body() body: unknown): Promise<BackupImportResult> {
    const { userId } = getTenant(req);
    return this.backup.import(userId, body);
  }
}
