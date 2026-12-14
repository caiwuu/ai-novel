import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";

/**
 * UsageDaily 增量累加。所有"写作时长 / 字数 / AI 调用 / 完稿数"都过这里。
 * 单条 SQL 既保证幂等，也避免读改写的并发问题。
 */
@Injectable()
export class UsageService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 中国本地日期 key（"YYYY-MM-DD"）。所有写作侧的"今日"都按 UTC+8 划。
   */
  static todayKey(d = new Date()): string {
    const local = new Date(d.getTime() + 8 * 60 * 60_000);
    return local.toISOString().slice(0, 10);
  }

  async addDelta(
    userId: string,
    delta: {
      words?: number;
      minutes?: number;
      aiCalls?: number;
      chaptersDone?: number;
    },
  ): Promise<void> {
    const day = UsageService.todayKey();
    const words = Math.max(0, Math.round(delta.words ?? 0));
    const minutes = Math.max(0, Math.round(delta.minutes ?? 0));
    const aiCalls = Math.max(0, Math.round(delta.aiCalls ?? 0));
    const chaptersDone = Math.max(0, Math.round(delta.chaptersDone ?? 0));

    if (words + minutes + aiCalls + chaptersDone === 0) return;

    // upsert 单条；hourly 字段先放占位 array，由统计任务按需重算
    await this.prisma.usageDaily.upsert({
      where: { userId_day: { userId, day } },
      update: {
        wordsWritten: { increment: words },
        minutesActive: { increment: minutes },
        aiCalls: { increment: aiCalls },
        chaptersDone: { increment: chaptersDone },
      },
      create: {
        userId,
        day,
        wordsWritten: words,
        minutesActive: minutes,
        aiCalls,
        chaptersDone,
        hourly: emptyHourly() as unknown as Prisma.InputJsonValue,
      },
    });
  }
}

function emptyHourly(): Array<{ h: number; w: number }> {
  return Array.from({ length: 24 }, (_, h) => ({ h, w: 0 }));
}
