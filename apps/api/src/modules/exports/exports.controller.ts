import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { createReadStream } from "node:fs";
import { ExportsService } from "./exports.service";
import { CreateExportDto } from "./dto";
import { getTenant } from "../../common/tenant-context";
import type {
  CreateExportResponse,
  ExportTaskDTO,
} from "@ai-novel/shared";

@Controller()
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Post("works/:workId/exports")
  async create(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Body() body: CreateExportDto,
  ): Promise<CreateExportResponse> {
    const { userId } = getTenant(req);
    return this.exports.createForWork(userId, workId, body);
  }

  @Get("works/:workId/exports")
  async listForWork(
    @Req() req: Request,
    @Param("workId") workId: string,
    @Query("limit") limitRaw?: string,
  ): Promise<ExportTaskDTO[]> {
    const { userId } = getTenant(req);
    const limit = Math.min(50, Math.max(1, Number(limitRaw) || 20));
    return this.exports.listForWork(userId, workId, limit);
  }

  @Get("exports/:id")
  async getOne(
    @Req() req: Request,
    @Param("id") id: string,
  ): Promise<ExportTaskDTO> {
    const { userId } = getTenant(req);
    return this.exports.getById(userId, id);
  }

  /**
   * §9 单机直链下载。多租户应该由 ExportsService 改返回 S3 presigned url
   * → 客户端 302。这里暂不处理多租户分支。
   */
  @Get("exports/:id/download")
  async download(
    @Req() req: Request,
    @Param("id") id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const { userId } = getTenant(req);
    const meta = await this.exports.resolveDownload(userId, id);
    res.setHeader("Content-Type", meta.mime);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${encodeURIComponent(meta.filename)}"`,
    );
    return new StreamableFile(createReadStream(meta.filePath));
  }
}
