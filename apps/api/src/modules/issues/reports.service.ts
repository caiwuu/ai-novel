import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import {
  ERROR_CODES,
  type AnalysisReportDTO,
  type AnalysisReportPayload,
} from "@ai-novel/shared";

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async latest(userId: string, workId: string): Promise<AnalysisReportDTO | null> {
    await this.assertWorkOwner(userId, workId);
    const r = await this.prisma.analysisReport.findFirst({
      where: { workId },
      orderBy: { generatedAt: "desc" },
    });
    return r ? this.toDto(r) : null;
  }

  async detail(userId: string, id: string): Promise<AnalysisReportDTO> {
    const r = await this.prisma.analysisReport.findUnique({ where: { id } });
    if (!r) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.REPORT_NOT_FOUND, message: `Report ${id} not found` },
      });
    }
    await this.assertWorkOwner(userId, r.workId);
    return this.toDto(r);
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
    generatedAt: Date;
    payload: unknown;
    basisChapters: number;
    basisWords: number;
  }): AnalysisReportDTO {
    return {
      id: r.id,
      workId: r.workId,
      generatedAt: r.generatedAt.toISOString(),
      basisChapters: r.basisChapters,
      basisWords: r.basisWords,
      payload: r.payload as AnalysisReportPayload,
    };
  }
}
