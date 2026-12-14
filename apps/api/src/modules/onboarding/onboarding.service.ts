import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";
import {
  DEFAULT_TARGET_WORDS,
  COVER_COLORS,
  COVER_ICONS,
  type CommitOnboardingResponse,
  type CoverColor,
  type CoverIcon,
  type OnboardingCharacterDraft,
  type OnboardingDraft,
  type OnboardingOutlineDraft,
  type OnboardingRuleDraft,
  type WorldCategory,
} from "@ai-novel/shared";
import type { CommitOnboardingDto, UpdateOnboardingDto } from "./dto";
import { Prisma, type WorkOnboarding } from "@prisma/client";
import { ulid } from "ulid";
import { enqueueOnboardSeedAll } from "../ai-tasks/enqueue-onboard-seed-all";
import { AI_TASKS_QUEUE, getQueue } from "../ai-tasks/queue";
import { QuotaService } from "../quota/quota.service";
import type { OnboardingGenerateResponse } from "@ai-novel/shared";


/**
 * 题材到默认封面图标的映射（无 AI 时也能给出像样的默认值）。
 * 见 §2.10 D11：服务端控制视觉。
 */
const GENRE_TO_ICON: Record<string, CoverIcon> = {
  xuanhuan: "mountain",
  xianxia: "pagoda",
  scifi: "wave",
  fantasy: "frame",
  urban: "field",
  history: "pagoda",
  mystery: "frame",
  wuxia: "sword",
};

@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quota: QuotaService,
  ) {}

  // ---------- CRUD ----------

  async create(userId: string): Promise<OnboardingDraft> {
    const row = await this.prisma.workOnboarding.create({
      data: { id: newId("onb"), userId, step: 1 },
    });
    return this.toDraft(row);
  }

  async findOne(userId: string, id: string): Promise<OnboardingDraft> {
    const row = await this.findOwned(userId, id);
    return this.toDraft(row);
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateOnboardingDto,
  ): Promise<OnboardingDraft> {
    const existing = await this.findOwned(userId, id);
    if (existing.committedAt) {
      throw new ConflictException({
        code: "ONBOARDING_ALREADY_COMMITTED",
        message: "已提交的草稿不可再修改",
      });
    }

    const data: Prisma.WorkOnboardingUpdateInput = {};
    if (dto.step !== undefined) data.step = dto.step;
    if (dto.oneLiner !== undefined) data.oneLiner = dto.oneLiner;
    if (dto.desire !== undefined) data.desire = dto.desire;
    if (dto.obstacle !== undefined) data.obstacle = dto.obstacle;
    if (dto.flaw !== undefined) data.flaw = dto.flaw;
    if (dto.conflict !== undefined) data.conflict = dto.conflict;
    if (dto.cost !== undefined) data.cost = dto.cost;
    if (dto.genre !== undefined) data.genre = dto.genre;
    if (dto.labels !== undefined) data.labels = dto.labels;
    if (dto.style !== undefined) data.style = dto.style;
    if (dto.generatedTitles !== undefined) data.generatedTitles = dto.generatedTitles;
    if (dto.generatedSummary !== undefined) data.generatedSummary = dto.generatedSummary;
    if (dto.generatedRules !== undefined) {
      data.generatedRules = dto.generatedRules as unknown as Prisma.InputJsonValue;
    }
    if (dto.generatedChars !== undefined) {
      data.generatedChars = dto.generatedChars as unknown as Prisma.InputJsonValue;
    }
    if (dto.generatedOutline !== undefined) {
      data.generatedOutline = (dto.generatedOutline ??
        Prisma.JsonNull) as unknown as Prisma.InputJsonValue;
    }

    const updated = await this.prisma.workOnboarding.update({
      where: { id },
      data,
    });
    return this.toDraft(updated);
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.findOwned(userId, id);
    if (existing.committedAt) {
      throw new ConflictException({
        code: "ONBOARDING_ALREADY_COMMITTED",
        message: "已提交的草稿不能删除",
      });
    }
    await this.prisma.workOnboarding.delete({ where: { id } });
  }

  // ---------- AI 生成（M2） ----------

  async startGenerate(
    userId: string,
    id: string,
  ): Promise<OnboardingGenerateResponse> {
    const draft = await this.findOwned(userId, id);
    if (draft.committedAt) {
      throw new ConflictException({
        code: "ONBOARDING_ALREADY_COMMITTED",
        message: "已提交的草稿无法再次生成",
      });
    }
    if (draft.generationStatus === "running") {
      throw new ConflictException({
        code: "ONBOARDING_ALREADY_GENERATING",
        message: "上一次生成尚未结束",
      });
    }
    if (!draft.oneLiner || draft.oneLiner.length < 10) {
      throw new ConflictException({
        code: "VALIDATION_FAILED",
        message: "请先填写一句话故事（至少 10 个字）",
      });
    }

    // 清空上次的生成结果（避免老数据混入新 prompt 上下文）
    await this.prisma.workOnboarding.update({
      where: { id },
      data: {
        generationStatus: "running",
        generationError: null,
        generatedTitles: [],
        generatedSummary: null,
        generatedRules: Prisma.JsonNull,
        generatedChars: Prisma.JsonNull,
        generatedOutline: Prisma.JsonNull,
      },
    });

    return enqueueOnboardSeedAll(
      this.prisma,
      { userId, onboardingId: id },
      this.quota,
    );
  }

  async regenerateTitles(
    userId: string,
    id: string,
  ): Promise<{ taskId: string }> {
    const draft = await this.findOwned(userId, id);
    if (draft.committedAt) {
      throw new ConflictException({
        code: "ONBOARDING_ALREADY_COMMITTED",
        message: "已提交的草稿无法再次生成",
      });
    }
    const taskId = `t_${ulid()}_rt`;
    await this.prisma.aITask.create({
      data: {
        id: taskId,
        userId,
        type: "onboard_titles",
        category: "onboarding",
        status: "pending",
        input: { onboardingId: id },
        refKind: "onboarding",
        refId: id,
      },
    });
    await getQueue().add("onboard_titles", { taskId });
    return { taskId };
  }

  async getGenerationStatus(
    userId: string,
    id: string,
  ): Promise<{
    generationStatus: string | null;
    generationError: string | null;
    lastGeneratedAt: string | null;
    parentTaskId: string | null;
    children: Array<{
      taskId: string;
      type: string;
      status: string;
      progress: number;
    }>;
  }> {
    const draft = await this.findOwned(userId, id);
    const [parent, children] = await Promise.all([
      this.prisma.aITask.findFirst({
        where: {
          userId,
          refKind: "onboarding",
          refId: id,
          type: "onboard_seed_all",
        },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      }),
      this.prisma.aITask.findMany({
        where: {
          userId,
          refKind: "onboarding",
          refId: id,
          type: { not: "onboard_seed_all" },
        },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, type: true, status: true, progress: true },
      }),
    ]);
    return {
      generationStatus: draft.generationStatus,
      generationError: draft.generationError,
      lastGeneratedAt: draft.lastGeneratedAt?.toISOString() ?? null,
      parentTaskId: parent?.id ?? null,
      children: children.map((c) => ({
        taskId: c.id,
        type: c.type,
        status: c.status,
        progress: c.progress,
      })),
    };
  }

  // ---------- commit 事务 ----------

  async commit(
    userId: string,
    id: string,
    dto: CommitOnboardingDto,
  ): Promise<CommitOnboardingResponse> {
    const draft = await this.findOwned(userId, id);
    if (draft.committedAt && draft.workId) {
      // 幂等：已提交则直接回传现有 workId（前端重复点击不至于报错）
      return this.committedResponse(draft.workId);
    }

    // 原子抢占提交权：并发 commit 下只有一个请求能把 committedAt 从 null 置起，
    // 其余请求走幂等等待（之前"先查再提交"的 TOCTOU 会并发建出多个 Work）。
    const claim = await this.prisma.workOnboarding.updateMany({
      where: { id, committedAt: null },
      data: { committedAt: new Date() },
    });
    if (claim.count === 0) {
      // 输掉抢占：赢家的事务可能还在跑，小轮询等 workId 就位
      for (let i = 0; i < 10; i++) {
        const cur = await this.prisma.workOnboarding.findUnique({
          where: { id },
          select: { workId: true },
        });
        if (cur?.workId) return this.committedResponse(cur.workId);
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new ConflictException({
        code: "ONBOARDING_ALREADY_COMMITTED",
        message: "草稿正在被提交，请稍后刷新",
      });
    }

    const chars = parseChars(draft.generatedChars);
    const rules = parseRules(draft.generatedRules);
    const outline = parseOutline(draft.generatedOutline);

    // P2-A3 §16.6 默认全勾选：dto 未传 selectedCharIndices / selectedRuleIndices 时，
    // 把所有 generated chars/rules 都落库（用户能在 commit 前主动反勾，但默认不要漏）。
    const selectedChars =
      dto.selectedCharIndices === undefined
        ? chars
        : dto.selectedCharIndices
            .map((i) => chars[i])
            .filter((c): c is OnboardingCharacterDraft => Boolean(c));
    const selectedRules =
      dto.selectedRuleIndices === undefined
        ? rules
        : dto.selectedRuleIndices
            .map((i) => rules[i])
            .filter((r): r is OnboardingRuleDraft => Boolean(r));

    const coverColor = pickRandom(COVER_COLORS);
    const coverIcon = (draft.genre && GENRE_TO_ICON[draft.genre]) ?? pickRandom(COVER_ICONS);
    const targetWords = dto.targetWords ?? DEFAULT_TARGET_WORDS;
    const tags = (draft.labels ?? []).slice(0, 6);

    const result = await this.prisma.$transaction(async (tx) => {
      const work = await tx.work.create({
        data: {
          id: newId("w"),
          userId,
          title: dto.title.trim(),
          genre: draft.genre,
          style: draft.style,
          targetWords,
          coreDesire: draft.desire,
          coreObstacle: draft.obstacle,
          coreFlaw: draft.flaw,
          coreConflict: draft.conflict,
          coreCost: draft.cost,
          coverColor,
          coverIcon,
          tags,
          status: "writing",
        },
      });

      // M-OutlineLite：三幕骨架直接落到 Volume × 3。
      // - outline 存在：建三卷，description 写入 act1/act2/act3，title 用 LLM 产出的卷名
      //   （兜底「卷一/卷二/卷三」），三卷各默认 10 章。
      // - outline 缺失（用户没生成或失败）：回退到老行为，只建一卷"卷一"。
      const volumeOne = await tx.volume.create({
        data: {
          id: newId("v"),
          workId: work.id,
          title: outline?.act1Title?.trim()
            ? `卷一 · ${outline.act1Title.trim()}`
            : "卷一",
          description: outline?.act1 ?? null,
          order: 1,
          targetChapters: 10,
        },
      });
      if (outline) {
        await tx.volume.createMany({
          data: [
            {
              id: newId("v"),
              workId: work.id,
              title: outline.act2Title?.trim()
                ? `卷二 · ${outline.act2Title.trim()}`
                : "卷二",
              description: outline.act2,
              order: 2,
              targetChapters: 10,
            },
            {
              id: newId("v"),
              workId: work.id,
              title: outline.act3Title?.trim()
                ? `卷三 · ${outline.act3Title.trim()}`
                : "卷三",
              description: outline.act3,
              order: 3,
              targetChapters: 10,
            },
          ],
        });
      }

      const chapter = await tx.chapter.create({
        data: {
          id: newId("c"),
          workId: work.id,
          volumeId: volumeOne.id,
          order: 1,
          number: 1,
          // 章号由界面拼（「第1章 · 序章」），标题里再写一遍就成了「第1章 · 第1章 序章」
          title: "序章",
          status: "draft",
          goal: draft.generatedSummary ?? draft.oneLiner,
        },
      });

      if (selectedRules.length > 0) {
        await tx.worldEntry.createMany({
          data: selectedRules.map((r) => ({
            id: newId("we"),
            workId: work.id,
            userId,
            category: r.category as WorldCategory,
            title: r.title,
            summary: r.summary ?? null,
            // §16.6 worker 输出 desc:string，写到 WorldEntry.desc
            desc: r.desc ?? null,
            rules: [],
          })),
        });
      }

      if (selectedChars.length > 0) {
        await tx.character.createMany({
          data: selectedChars.map((c) => ({
            id: newId("ch"),
            workId: work.id,
            userId,
            name: c.name,
            roleType: c.roleType,
            // §16.6 worker 输出 intro/motivation/flaw/appearance/tags：
            // motivation → desire，appearance 拼到 intro 末尾，tags 作为「标签」拼在最后。
            // 以前 tags 写进 aliases——但 aliases 是正文里认人用的「别名」，
            // 「纸扎铺」「假名送尸」成了别名，正文一提纸扎铺就算这个人出场了
            intro:
              [
                c.intro,
                c.appearance ? `外观：${c.appearance}` : null,
                c.tags?.length ? `标签：${c.tags.join(" / ")}` : null,
              ]
                .filter(Boolean)
                .join("\n") || null,
            desire: c.motivation ?? null,
            aliases: [],
            flaw: c.flaw ?? null,
            arc: null,
          })),
        });
      }

      await tx.workOnboarding.update({
        where: { id },
        data: { workId: work.id, step: 5 },
      });

      // C.1 leftover：未选中的 AI 标题候选自动归档到灵感库（fire-and-forget 语义，
      // 但放事务里保证一致；量最多 4 条）
      const leftoverTitles = (draft.generatedTitles ?? []).filter(
        (t) => t && t !== dto.title.trim(),
      );
      if (leftoverTitles.length > 0) {
        await tx.inspirationItem.createMany({
          data: leftoverTitles.map((t) => ({
            id: newId("ins"),
            userId,
            workId: work.id,
            // 书名不是正文素材：存成「已归档」，留在灵感库里备查，
            // 但不进写作页「未用灵感 · 一键插回正文」——否则新书第一章就提示把书名插进正文
            kind: "custom",
            title: t,
            content: `创建引导未选用的书名候选：《${t}》`,
            tags: ["备选书名"],
            source: "ai",
            status: "archived",
          })),
        });
      }

      return { workId: work.id, firstChapterId: chapter.id };
    }).catch(async (e) => {
      // 事务失败必须释放抢占标记，否则草稿永久卡在"已提交但无 workId"
      await this.prisma.workOnboarding
        .updateMany({ where: { id, workId: null }, data: { committedAt: null } })
        .catch(() => {});
      throw e;
    });

    return result;
  }

  /** 幂等回包：按 workId 找首章 */
  private async committedResponse(
    workId: string,
  ): Promise<CommitOnboardingResponse> {
    const firstChapter = await this.prisma.chapter.findFirst({
      where: { workId, deletedAt: null },
      orderBy: { order: "asc" },
    });
    if (firstChapter) {
      return { workId, firstChapterId: firstChapter.id };
    }
    throw new ConflictException({
      code: "ONBOARDING_ALREADY_COMMITTED",
      message: "已提交但未能定位首章节，请联系管理员",
    });
  }

  // ---------- helpers ----------

  private async findOwned(userId: string, id: string): Promise<WorkOnboarding> {
    const row = await this.prisma.workOnboarding.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException({
        code: "ONBOARDING_NOT_FOUND",
        message: "草稿不存在",
      });
    }
    if (row.userId !== userId) {
      throw new ForbiddenException({
        code: "FORBIDDEN",
        message: "不属于当前用户",
      });
    }
    return row;
  }

  private toDraft(row: WorkOnboarding): OnboardingDraft {
    return {
      id: row.id,
      step: row.step,
      oneLiner: row.oneLiner,
      desire: row.desire,
      obstacle: row.obstacle,
      flaw: row.flaw,
      conflict: row.conflict,
      cost: row.cost,
      genre: row.genre,
      labels: row.labels,
      style: row.style,
      generatedTitles: row.generatedTitles,
      generatedSummary: row.generatedSummary,
      generatedRules: parseRules(row.generatedRules),
      generatedChars: parseChars(row.generatedChars),
      generatedOutline: parseOutline(row.generatedOutline),
      committedAt: row.committedAt?.toISOString() ?? null,
      workId: row.workId,
      generationStatus:
        (row.generationStatus as OnboardingDraft["generationStatus"]) ?? null,
      generationError: row.generationError ?? null,
      lastGeneratedAt: row.lastGeneratedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

// ---- Json -> typed helpers ----

function parseRules(value: unknown): OnboardingRuleDraft[] {
  if (!Array.isArray(value)) return [];
  return value as OnboardingRuleDraft[];
}

function parseChars(value: unknown): OnboardingCharacterDraft[] {
  if (!Array.isArray(value)) return [];
  return value as OnboardingCharacterDraft[];
}

function parseOutline(value: unknown): OnboardingOutlineDraft | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<OnboardingOutlineDraft>;
  if (typeof v.act1 !== "string" || typeof v.act2 !== "string" || typeof v.act3 !== "string") {
    return null;
  }
  return {
    act1: v.act1,
    act2: v.act2,
    act3: v.act3,
    act1Title: typeof v.act1Title === "string" ? v.act1Title : undefined,
    act2Title: typeof v.act2Title === "string" ? v.act2Title : undefined,
    act3Title: typeof v.act3Title === "string" ? v.act3Title : undefined,
  };
}

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}
