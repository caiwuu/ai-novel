import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { AITask, Prisma } from "@prisma/client";
import {
  COVER_COLORS,
  COVER_ICONS,
  DEFAULT_TARGET_WORDS,
  ERROR_CODES,
  manuscriptNumbers,
  splitParagraphs,
  type ImpactOutput,
  type ImpactRunDetail,
  type ImpactRunSummary,
  type ImpactTaskInput,
  type ImportManuscriptResult,
  type ProseMirrorDoc,
} from "@ai-novel/shared";
import { countWords, pmToPlainText } from "../../common/prosemirror";
import { newId } from "../../common/ulid";
import { getWordCountMode } from "../../common/word-count-mode";
import { PrismaService } from "../../prisma/prisma.service";
import { getQueue } from "../ai-tasks/queue";
import { QuotaService } from "../quota/quota.service";
import type { CreateImpactDto, ImportManuscriptDto, UpdateImpactFeedbackDto } from "./dto";

const TYPE = "impact_analysis";
const bad = (message: string) => new BadRequestException({ error: { code: ERROR_CODES.VALIDATION_FAILED, message } });
const missing = (code: string, message: string) => new NotFoundException({ error: { code, message } });

@Injectable()
export class ImpactService {
  constructor(private readonly prisma: PrismaService, private readonly quota: QuotaService) {}

  async create(userId: string, workId: string, dto: CreateImpactDto): Promise<{ id: string }> {
    await this.assertWork(userId, workId);
    const ask = dto.ask.trim();
    if (ask.length < 4) throw bad("请写清楚想改什么");
    let change: ImpactTaskInput["change"] = null;
    if (dto.chapterId) {
      const ch = await this.prisma.chapter.findFirst({
        where: { id: dto.chapterId, workId, deletedAt: null },
        select: { id: true, number: true, title: true, plainText: true },
      });
      if (!ch) throw missing(ERROR_CODES.CHAPTER_NOT_FOUND, "章节不存在");
      const all = splitParagraphs(ch.plainText);
      const picked = [...new Set(dto.paragraphs ?? [])].sort((a, b) => a - b);
      if (picked.some((i) => i >= all.length)) throw bad("选中的段落已经不在了，请重新选择");
      change = { chapterId: ch.id, chapterNumber: ch.number, chapterTitle: ch.title, paragraphs: picked.map((index) => ({ index, text: all[index] })) };
    } else if (dto.paragraphs?.length) throw bad("选了段落就要带上所在章节");
    const hasText = await this.prisma.chapter.count({ where: { workId, deletedAt: null, plainText: { not: null }, NOT: { plainText: "" } } });
    if (!hasText) throw bad("这部作品还没有正文，没有可以分析的内容");

    await this.quota.assertCanCall(userId, "work_analysis");
    const id = newId("t");
    const input: ImpactTaskInput = { workId, ask, change };
    await this.prisma.aITask.create({
      data: { id, userId, workId, type: TYPE, category: "work_analysis", status: "pending", input: input as unknown as Prisma.InputJsonValue, refKind: "work", refId: workId },
    });
    await getQueue().add(TYPE, { taskId: id });
    return { id };
  }

  async list(userId: string, workId: string): Promise<ImpactRunSummary[]> {
    await this.assertWork(userId, workId);
    const rows = await this.prisma.aITask.findMany({ where: { userId, workId, type: TYPE }, orderBy: { createdAt: "desc" }, take: 30 });
    return rows.map((r) => this.toSummary(r));
  }

  async detail(userId: string, id: string): Promise<ImpactRunDetail> {
    return this.toDetail(await this.find(userId, id));
  }

  async feedback(userId: string, id: string, dto: UpdateImpactFeedbackDto): Promise<ImpactRunDetail> {
    await this.find(userId, id);
    // 连点几条时并发写同一个 JSON 会互相覆盖，锁行后再读改写
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "AITask" WHERE id = ${id} FOR UPDATE`;
      const row = await tx.aITask.findUniqueOrThrow({ where: { id } });
      const out = row.output as unknown as ImpactOutput | null;
      if (row.status !== "succeeded" || !out) throw new ConflictException({ error: { code: ERROR_CODES.VALIDATION_FAILED, message: "分析还没完成" } });
      const fb = out.feedback ?? { verdicts: {}, missed: "" };
      if (dto.itemId !== undefined) {
        if (!out.items.some((i) => i.id === dto.itemId)) throw bad("这一条不在结果里");
        if (dto.verdict) fb.verdicts[dto.itemId] = dto.verdict;
        else delete fb.verdicts[dto.itemId];
      }
      if (dto.missed !== undefined) fb.missed = dto.missed;
      const saved = await tx.aITask.update({ where: { id }, data: { output: { ...out, feedback: fb } as unknown as Prisma.InputJsonValue } });
      return this.toDetail(saved);
    });
  }

  async paragraphs(userId: string, chapterId: string): Promise<{ paragraphs: string[] }> {
    const ch = await this.prisma.chapter.findFirst({
      where: { id: chapterId, deletedAt: null, work: { userId, deletedAt: null } },
      select: { plainText: true },
    });
    if (!ch) throw missing(ERROR_CODES.CHAPTER_NOT_FOUND, "章节不存在");
    return { paragraphs: splitParagraphs(ch.plainText) };
  }

  /** 导入旧稿：总是新建一部作品，不碰已有的 */
  async importManuscript(userId: string, dto: ImportManuscriptDto): Promise<ImportManuscriptResult> {
    const mode = await getWordCountMode(this.prisma, userId);
    const workId = newId("w");
    const volumes: Array<{ id: string; title: string; order: number }> = [];
    const perVolume = new Map<string, number>();
    let wordCount = 0;
    const rows = dto.chapters.flatMap((c) => {
      // PG 存不了 NUL，旧 TXT 里偶尔会有
      const paras = c.paragraphs.map((p) => p.replace(/\u0000/g, "").trim()).filter(Boolean);
      if (!paras.length) return [];
      const name = c.volume.trim() || "正文";
      // 只和上一卷比：不同位置的同名卷各算一卷，才能保住原来的先后
      let vol = volumes[volumes.length - 1];
      if (!vol || vol.title !== name) volumes.push((vol = { id: newId("v"), title: name, order: volumes.length + 1 }));
      const order = (perVolume.get(vol.id) ?? 0) + 1;
      perVolume.set(vol.id, order);
      const doc = { type: "doc", content: paras.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) } as ProseMirrorDoc;
      const plainText = pmToPlainText(doc);
      const words = countWords(plainText, mode);
      wordCount += words;
      return [{ id: newId("c"), volumeId: vol.id, order, title: c.title.trim() || "未命名", doc, plainText, words }];
    });
    if (!rows.length) throw bad("文件里没有可导入的正文");

    await this.prisma.$transaction(async (tx) => {
      await tx.work.create({
        data: { id: workId, userId, title: dto.title.trim() || "未命名旧稿", coverColor: COVER_COLORS[Math.floor(Math.random() * COVER_COLORS.length)], coverIcon: COVER_ICONS[Math.floor(Math.random() * COVER_ICONS.length)], tags: [], targetWords: Math.max(DEFAULT_TARGET_WORDS, wordCount), status: "writing" },
      });
      await tx.volume.createMany({ data: volumes.map((v) => ({ ...v, workId })) });
      const numbers = manuscriptNumbers(rows.map((r) => r.title));
      const data = rows.map((r, i) => ({
        id: r.id, workId, volumeId: r.volumeId, order: r.order, number: numbers[i], title: r.title, status: "done", flags: [],
        contentJson: r.doc as unknown as Prisma.InputJsonValue, plainText: r.plainText, wordCount: r.words,
        contentHash: createHash("sha256").update(r.plainText).digest("hex").slice(0, 16),
      }));
      for (let i = 0; i < data.length; i += 100) await tx.chapter.createMany({ data: data.slice(i, i + 100) });
    }, { timeout: 120_000, maxWait: 10_000 });
    return { workId, volumeCount: volumes.length, chapterCount: rows.length, wordCount };
  }

  // ---------------------------------------------------------------------------

  private async assertWork(userId: string, workId: string): Promise<void> {
    const w = await this.prisma.work.findFirst({ where: { id: workId, userId, deletedAt: null }, select: { id: true } });
    if (!w) throw missing(ERROR_CODES.WORK_NOT_FOUND, "作品不存在");
  }

  private async find(userId: string, id: string): Promise<AITask> {
    const row = await this.prisma.aITask.findFirst({ where: { id, userId, type: TYPE } });
    if (!row) throw missing(ERROR_CODES.IMPACT_NOT_FOUND, "这次分析不存在");
    return row;
  }

  private toSummary(r: AITask): ImpactRunSummary {
    const input = r.input as unknown as ImpactTaskInput;
    const items = (r.output as unknown as ImpactOutput | null)?.items ?? [];
    return {
      id: r.id, status: r.status as ImpactRunSummary["status"], progress: r.progress, ask: input.ask, change: input.change,
      directCount: items.filter((i) => i.level === "direct").length,
      indirectCount: items.filter((i) => i.level === "indirect").length,
      createdAt: r.createdAt.toISOString(),
    };
  }

  private toDetail(r: AITask): ImpactRunDetail {
    const err = r.error as { code?: string; message?: string } | null;
    return {
      ...this.toSummary(r),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      error: err ? { code: err.code ?? "INTERNAL_ERROR", message: err.message ?? "分析失败" } : null,
      output: (r.output as unknown as ImpactOutput | null) ?? null,
    };
  }
}
