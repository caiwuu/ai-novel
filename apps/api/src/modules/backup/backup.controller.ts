import { Controller, Get, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { getTenant } from "../../common/tenant-context";
import { PrismaService } from "../../prisma/prisma.service";

/**
 * A.4.3「数据」：全量 JSON 备份下载。
 * 覆盖当前用户全部业务数据（含章节正文 ProseMirror JSON），
 * 用于单机迁移 / 离线留档。文件名带日期，浏览器直接下载。
 */
@Controller("backup")
export class BackupController {
  constructor(private readonly prisma: PrismaService) {}

  @Get("export")
  async export(@Req() req: Request, @Res() res: Response) {
    const { userId } = getTenant(req);

    const [works, volumes, chapters, characters, relations, worldEntries, foreshadows, inspirations, materials, settings] =
      await Promise.all([
        this.prisma.work.findMany({ where: { userId } }),
        this.prisma.volume.findMany({ where: { work: { userId } } }),
        this.prisma.chapter.findMany({ where: { work: { userId } } }),
        this.prisma.character.findMany({ where: { userId } }),
        this.prisma.characterRelation.findMany({ where: { work: { userId } } }),
        this.prisma.worldEntry.findMany({ where: { userId } }),
        this.prisma.foreshadow.findMany({ where: { userId } }),
        this.prisma.inspirationItem.findMany({ where: { userId } }),
        this.prisma.materialItem.findMany({ where: { userId } }),
        this.prisma.userSettings.findUnique({ where: { userId } }),
      ]);

    const payload = {
      meta: {
        app: "ai-novel-studio",
        version: 1,
        exportedAt: new Date().toISOString(),
        userId,
      },
      works,
      volumes,
      chapters,
      characters,
      characterRelations: relations,
      worldEntries,
      foreshadows,
      inspirations,
      materials,
      settings,
    };

    const day = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="ai-novel-backup-${day}.json"`,
    );
    res.send(JSON.stringify(payload, null, 2));
  }
}
