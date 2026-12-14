import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import type {
  CreateExportInput,
  CreateExportResponse,
  ExportTaskDTO,
  ExportFormat,
  ExportScope,
  ExportStatus,
} from "@ai-novel/shared";
import { ERROR_CODES } from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";
import { getExportsQueue } from "./queue";

/**
 * §9 M5 导出根目录。单机模式：本地 ./data/exports/{userId}/{taskId}{ext}。
 * 多租户：换成 S3 client（先留接口）。
 */
const EXPORTS_ROOT =
  process.env.EXPORTS_ROOT || path.resolve(process.cwd(), "data/exports");

const DOWNLOAD_TTL_MS = 30 * 60 * 1000;

@Injectable()
export class ExportsService {
  constructor(private readonly prisma: PrismaService) {}

  // 入队 + 创建 ExportTask 行
  async createForWork(
    userId: string,
    workId: string,
    input: CreateExportInput,
  ): Promise<CreateExportResponse> {
    const work = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!work) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.WORK_NOT_FOUND, message: `Work ${workId} not found` },
      });
    }

    const scope: ExportScope = input.scope ?? "full";
    if (scope !== "full" && !input.scopeId) {
      throw new NotFoundException({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: `scope=${scope} requires scopeId`,
        },
      });
    }

    // 校验 scopeId 归属（若有）
    if (scope === "volume" && input.scopeId) {
      const v = await this.prisma.volume.findFirst({
        where: { id: input.scopeId, workId },
        select: { id: true },
      });
      if (!v) {
        throw new NotFoundException({
          error: { code: ERROR_CODES.VALIDATION_FAILED, message: "Volume not in this work" },
        });
      }
    }
    if (scope === "chapter" && input.scopeId) {
      const c = await this.prisma.chapter.findFirst({
        where: { id: input.scopeId, workId, deletedAt: null },
        select: { id: true },
      });
      if (!c) {
        throw new NotFoundException({
          error: { code: ERROR_CODES.VALIDATION_FAILED, message: "Chapter not in this work" },
        });
      }
    }

    const taskId = newId("exp");
    await this.prisma.exportTask.create({
      data: {
        id: taskId,
        userId,
        workId,
        format: input.format,
        scope,
        scopeId: input.scopeId ?? null,
        includeAnnotations: input.includeAnnotations ?? false,
        includeAiMarks: input.includeAiMarks ?? false,
        status: "pending",
      },
    });

    await getExportsQueue().add("export", { taskId });

    return { taskId };
  }

  async getById(userId: string, taskId: string): Promise<ExportTaskDTO> {
    const t = await this.prisma.exportTask.findFirst({
      where: { id: taskId, userId },
      include: { work: { select: { title: true } } },
    });
    if (!t) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.EXPORT_NOT_FOUND, message: `Export ${taskId} not found` },
      });
    }
    return mapToDTO(t);
  }

  async listForWork(
    userId: string,
    workId: string,
    limit = 20,
  ): Promise<ExportTaskDTO[]> {
    const ts = await this.prisma.exportTask.findMany({
      where: { userId, workId },
      include: { work: { select: { title: true } } },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return ts.map(mapToDTO);
  }

  /**
   * 下载：单机模式直接 sendFile；过期 / 不存在 → 404。
   * 校验文件确实在磁盘上（可能被清理任务删了）。
   */
  async resolveDownload(
    userId: string,
    taskId: string,
  ): Promise<{ filePath: string; mime: string; filename: string }> {
    const t = await this.prisma.exportTask.findFirst({
      where: { id: taskId, userId, status: "succeeded" },
      include: { work: { select: { title: true } } },
    });
    if (!t || !t.filePath) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.EXPORT_NOT_FOUND, message: "Export not ready" },
      });
    }
    if (t.expiresAt && t.expiresAt.getTime() < Date.now()) {
      throw new ForbiddenException({
        error: { code: ERROR_CODES.EXPORT_EXPIRED, message: "Download link expired" },
      });
    }
    try {
      await fs.access(t.filePath);
    } catch {
      throw new NotFoundException({
        error: { code: ERROR_CODES.EXPORT_FILE_MISSING, message: "Export file removed from disk" },
      });
    }
    const filename = `${sanitizeFileName(t.work.title)}${extOf(t.format as ExportFormat)}`;
    return {
      filePath: t.filePath,
      mime: t.fileMime ?? "application/octet-stream",
      filename,
    };
  }
}

function mapToDTO(t: {
  id: string;
  workId: string;
  work: { title: string };
  format: string;
  scope: string;
  scopeId: string | null;
  status: string;
  progress: number;
  fileMime: string | null;
  fileSizeBytes: number | null;
  expiresAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}): ExportTaskDTO {
  // 单机模式：完成后给 /api/v1/exports/:id/download 相对地址
  const downloadUrl =
    t.status === "succeeded" &&
    (!t.expiresAt || t.expiresAt.getTime() > Date.now())
      ? `/api/v1/exports/${t.id}/download`
      : null;
  return {
    id: t.id,
    workId: t.workId,
    workTitle: t.work.title,
    format: t.format as ExportFormat,
    scope: t.scope as ExportScope,
    scopeId: t.scopeId,
    status: t.status as ExportStatus,
    progress: t.progress,
    downloadUrl,
    fileMime: t.fileMime,
    fileSizeBytes: t.fileSizeBytes,
    expiresAt: t.expiresAt?.toISOString() ?? null,
    errorCode: t.errorCode,
    errorMessage: t.errorMessage,
    startedAt: t.startedAt?.toISOString() ?? null,
    finishedAt: t.finishedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  };
}

function extOf(format: ExportFormat): string {
  switch (format) {
    case "txt":
      return ".txt";
    case "markdown":
      return ".zip";
    case "epub":
      return ".epub";
    case "pdf":
    case "report_pdf":
      return ".pdf";
  }
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 80);
}

export { EXPORTS_ROOT, DOWNLOAD_TTL_MS };
