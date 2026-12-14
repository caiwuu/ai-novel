/**
 * §M7.3 4 个工作台工具：灵感 / 大纲 / 设定 / 角色 批量生成。
 *
 * 与 worker 的差异：
 *  - 同步执行：不入 BullMQ，直接 `await llm.chat(...)` → 校验 → 返结果
 *  - 不发 SSE：前端 modal spinner 等结果即可（10-30s 可接受）
 *  - 落 AITask 行做账：status 一次性写 succeeded（含 cost / tokens / output），
 *    供 /ai-history 历史 + /quota 配额聚合 一起统计
 *  - 失败：记 status=failed + error，扔到调用方让前端展示
 */
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {  ERROR_CODES,
  type AITaskType,
  type ToolCharacterBatchInput,
  type ToolCharacterBatchOutput,
  type ToolCoreSuggestInput,
  type ToolCoreSuggestOutput,
  type ToolInspireSeedsInput,
  type ToolInspireSeedsOutput,
  type ToolKind,
  type ToolOutlineGenInput,
  type ToolOutlineGenOutput,
  type ToolRunResponse,
  type ToolWorldBatchInput,
  type ToolWorldBatchOutput,
  genreLabel,
  styleLabel,
} from "@ai-novel/shared";
import { ulid } from "ulid";
import { z } from "zod";
import { PrismaService } from "../../prisma/prisma.service";
import { QuotaService } from "../quota/quota.service";
import {
  estimateCost,
  ToolsLLMClient,
  type LLMChatResult,
} from "./llm-client";
import {
  buildCharacterBatch,
  buildCoreSuggest,
  buildInspireSeeds,
  buildOutlineGen,
  buildWorldBatch,
  type WorkToolCtx,
  type BuiltPrompt,
} from "./prompts";

const TOOL_KIND_TO_TYPE: Record<ToolKind, AITaskType> = {
  inspire_seeds: "tool_inspire_seeds",
  outline_gen: "tool_outline_gen",
  world_batch: "tool_world_batch",
  character_batch: "tool_character_batch",
  core_suggest: "tool_core_suggest",
};

@Injectable()
export class ToolsService {
  private readonly logger = new Logger("ToolsService");
  private llm: ToolsLLMClient | null = null;
  private mockEnabled: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly quota: QuotaService,
  ) {
    this.mockEnabled = this.config.get<string>("LLM_MOCK", "0") === "1";
  }

  private getClient(): ToolsLLMClient {
    if (!this.llm) {
      this.llm = new ToolsLLMClient({
        baseURL: this.config.get<string>(
          "LLM_BASE_URL",
          "https://api.deepseek.com/v1",
        ),
        apiKey: this.config.get<string>("LLM_API_KEY", ""),
        defaultModel: this.config.get<string>(
          "LLM_DEFAULT_MODEL",
          "deepseek-chat",
        ),
        timeoutMs: Number(this.config.get<string>("LLM_TIMEOUT_MS", "90000")),
        extraHeaders: this.config.get<string>("LLM_EXTRA_HEADERS", ""),
        thinking: this.config.get<string>("LLM_THINKING", ""),
      });
    }
    return this.llm;
  }

  // ---------------------------------------------------------------------------
  // 4 个对外方法
  // ---------------------------------------------------------------------------

  async runInspireSeeds(
    userId: string,
    input: ToolInspireSeedsInput,
  ): Promise<ToolRunResponse<ToolInspireSeedsOutput>> {
    const built = buildInspireSeeds(input);
    return this.runJsonTool<ToolInspireSeedsOutput>(
      userId,
      "inspire_seeds",
      input,
      built,
      null,
      () => MOCK_INSPIRE_SEEDS,
    );
  }

  async runOutlineGen(
    userId: string,
    input: ToolOutlineGenInput,
  ): Promise<ToolRunResponse<ToolOutlineGenOutput>> {
    if (!input.workId) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.TOOL_INPUT_INVALID,
          message: "workId is required for outline_gen",
        },
      });
    }
    const work = await this.prisma.work.findFirst({
      where: { id: input.workId, userId, deletedAt: null },
      select: {
        id: true,
        title: true,
        genre: true,
        style: true,
        coreDesire: true,
        coreObstacle: true,
        coreFlaw: true,
        coreConflict: true,
        coreCost: true,
        chapters: {
          where: { deletedAt: null },
          select: { number: true, title: true, summary: true },
          orderBy: { number: "asc" },
          take: 60,
        },
        characters: {
          select: { name: true, roleType: true, intro: true },
          take: 12,
        },
        volumes: {
          where: { deletedAt: null },
          orderBy: { order: "asc" },
          select: {
            title: true,
            description: true,
            order: true,
            targetChapters: true,
            _count: { select: { chapters: { where: { deletedAt: null } } } },
          },
        },
      },
    });
    if (!work) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.WORK_NOT_FOUND, message: "work not found" },
      });
    }
    const built = buildOutlineGen(input, {
      workTitle: work.title,
      workGenre: genreLabel(work.genre),
      workStyle: styleLabel(work.style),
      coreDesire: work.coreDesire,
      coreObstacle: work.coreObstacle,
      coreFlaw: work.coreFlaw,
      coreConflict: work.coreConflict,
      coreCost: work.coreCost,
      existingChapters: work.chapters.map((c) => ({
        number: c.number,
        title: c.title,
        summary: c.summary,
      })),
      characters: work.characters,
      volumes: work.volumes.map((v) => ({
        order: v.order,
        title: v.title,
        description: v.description,
        targetChapters: v.targetChapters,
        writtenChapters: v._count.chapters,
      })),
    });
    return this.runJsonTool<ToolOutlineGenOutput>(
      userId,
      "outline_gen",
      input,
      built,
      input.workId,
      () => MOCK_OUTLINE_GEN(work.chapters.length),
    );
  }

  async runWorldBatch(
    userId: string,
    input: ToolWorldBatchInput,
  ): Promise<ToolRunResponse<ToolWorldBatchOutput>> {
    const ctx = input.workId
      ? await this.loadWorkToolCtx(userId, input.workId)
      : undefined;
    const built = buildWorldBatch(input, ctx);
    const existing = new Set(ctx?.worldEntries.map((w) => normName(w.title)));
    return this.runJsonTool<ToolWorldBatchOutput>(
      userId,
      "world_batch",
      input,
      built,
      input.workId ?? null,
      () => MOCK_WORLD_BATCH,
      (out) => {
        const skipped = out.rules.filter((r) => existing.has(normName(r.title))).map((r) => r.title);
        return {
          ...out,
          rules: out.rules.filter((r) => !existing.has(normName(r.title))),
          ...(skipped.length ? { skippedDuplicates: skipped } : {}),
        };
      },
    );
  }

  async runCharacterBatch(
    userId: string,
    input: ToolCharacterBatchInput,
  ): Promise<ToolRunResponse<ToolCharacterBatchOutput>> {
    // 总数上限与 schema（characters maxItems=20）保持一致，超了直接 400
    // 而不是让 LLM 生成完再被 zod 拒（曾发生：UI 配 14 个 vs 旧 schema cap 8）
    const total = (input.composition ?? []).reduce(
      (sum, c) => sum + Math.max(0, c.count),
      0,
    );
    if (total > 20) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: `一次最多生成 20 个角色（当前 ${total} 个）`,
        },
      });
    }
    const ctx = input.workId
      ? await this.loadWorkToolCtx(userId, input.workId)
      : undefined;
    const built = buildCharacterBatch(input, ctx);
    const existing = new Set(ctx?.characters.map((c) => normName(c.name)));
    return this.runJsonTool<ToolCharacterBatchOutput>(
      userId,
      "character_batch",
      input,
      built,
      input.workId ?? null,
      () => MOCK_CHARACTER_BATCH,
      (out) => {
        const skipped = out.characters.filter((c) => existing.has(normName(c.name))).map((c) => c.name);
        return {
          ...out,
          characters: out.characters.filter((c) => !existing.has(normName(c.name))),
          ...(skipped.length ? { skippedDuplicates: skipped } : {}),
        };
      },
    );
  }

  /** 创建引导第 2 步「AI 帮我填」 */
  async runCoreSuggest(
    userId: string,
    input: ToolCoreSuggestInput,
  ): Promise<ToolRunResponse<ToolCoreSuggestOutput>> {
    return this.runJsonTool<ToolCoreSuggestOutput>(
      userId,
      "core_suggest",
      input,
      buildCoreSuggest(input),
      null,
      () => MOCK_CORE_SUGGEST,
    );
  }

  /**
   * 设定 / 角色生成器绑定作品时的上下文：五字段要点 + 已有角色 + 已有设定。
   * 没有这个，生成器只看题材，会造出与书里已有人物撞名、撞职能的角色。
   */
  private async loadWorkToolCtx(
    userId: string,
    workId: string,
  ): Promise<WorkToolCtx> {
    const work = await this.prisma.work.findFirst({
      where: { id: workId, userId, deletedAt: null },
      select: {
        title: true,
        genre: true,
        style: true,
        coreDesire: true,
        coreConflict: true,
        characters: {
          select: { name: true, roleType: true, intro: true },
          orderBy: { createdAt: "asc" },
          take: 24,
        },
        worldEntries: {
          select: { title: true, category: true, summary: true },
          orderBy: [{ pinned: "desc" }, { createdAt: "asc" }],
          take: 24,
        },
      },
    });
    if (!work) {
      throw new NotFoundException({
        error: { code: ERROR_CODES.WORK_NOT_FOUND, message: "work not found" },
      });
    }
    return {
      workTitle: work.title,
      workGenre: genreLabel(work.genre),
      workStyle: styleLabel(work.style),
      coreDesire: work.coreDesire,
      coreConflict: work.coreConflict,
      characters: work.characters,
      worldEntries: work.worldEntries,
    };
  }

  // ---------------------------------------------------------------------------
  // 共用执行：配额 → AITask 行（pending）→ LLM → 校验 → 落 succeeded（含 cost）→ 计费
  // ---------------------------------------------------------------------------
  private async runJsonTool<TOut>(
    userId: string,
    kind: ToolKind,
    input: unknown,
    built: BuiltPrompt,
    workId: string | null,
    mockFactory: () => TOut,
    /** 校验通过后、落库前的最后一道过滤（如剔除与作品已有内容重名的条目） */
    postFilter?: (out: TOut) => TOut,
  ): Promise<ToolRunResponse<TOut>> {
    // 1. 配额拦截（categroy = 'tools'）
    await this.quota.assertCanCall(userId, "tools");

    const taskType = TOOL_KIND_TO_TYPE[kind];
    const taskId = `t_${ulid()}_${kind.slice(0, 4)}`;

    // 2. AITask pending 行（同步执行也落库，方便 /ai-history 看到记录）
    await this.prisma.aITask.create({
      data: {
        id: taskId,
        userId,
        workId,
        type: taskType,
        category: "tools",
        status: "running",
        input: input as object,
        startedAt: new Date(),
      },
    });

    try {
      // 3. 调 LLM（mock 模式直接返 stub）
      let llmRes: LLMChatResult;
      let parsed: TOut;
      if (this.mockEnabled) {
        const stub = mockFactory();
        llmRes = {
          content: JSON.stringify(stub),
          promptTokens: 200,
          completionTokens: 800,
          modelUsed: "mock",
          finishReason: "stop",
        };
        parsed = stub;
      } else {
        const firstRes = await this.callLLMWithFallback(built, userId);
        try {
          parsed = this.parseAndValidate<TOut>(kind, firstRes.content, built.zod);
          llmRes = firstRes;
        } catch (e) {
          if (!(e instanceof OutputInvalidError)) throw e;
          const issuesSummary = JSON.stringify(e.issues).slice(0, 1200);
          this.logger.warn(
            `tool ${kind} zod fail, retry once. issues=${issuesSummary}`,
          );
          const retryBuilt: BuiltPrompt = {
            ...built,
            temperature: Math.max(0.05, built.temperature * 0.45),
            user:
              built.user +
              "\n\n【上一次输出未通过 schema 校验】\n" +
              "校验问题如下：\n" +
              issuesSummary +
              "\n请严格按 schema 字段名和类型重新生成。不要输出 markdown，不要额外字段；字符串略短也可以，但必须完整覆盖要求数量。仅返回 JSON。",
          };
          const retryRes = await this.callLLMWithFallback(retryBuilt, userId);
          parsed = this.parseAndValidate<TOut>(kind, retryRes.content, built.zod);
          llmRes = retryRes;
        }
      }

      if (postFilter) parsed = postFilter(parsed);

      // 4. 计费 + 落 succeeded
      const cost = this.mockEnabled ? 0 : estimateCost(llmRes);
      await this.prisma.aITask.update({
        where: { id: taskId },
        data: {
          status: "succeeded",
          progress: 100,
          output: parsed as unknown as object,
          modelUsed: llmRes.modelUsed,
          promptTokens: llmRes.promptTokens,
          completionTokens: llmRes.completionTokens,
          costMicroUsd: cost,
          finishedAt: new Date(),
        },
      });

      // 5. 配额累加（saas 模式）
      try {
        await this.quota.recordUsage(userId, "tools", cost);
      } catch (e) {
        // 计费失败不影响业务，记日志即可
        this.logger.warn(`recordUsage failed for ${taskId}: ${e}`);
      }

      return {
        taskId,
        output: parsed,
        costMicroUsd: cost,
        promptTokens: llmRes.promptTokens,
        completionTokens: llmRes.completionTokens,
        modelUsed: llmRes.modelUsed,
      };
    } catch (e) {
      // 标记失败 + 把错误码透传
      const code =
        e instanceof OutputInvalidError
          ? ERROR_CODES.TOOL_OUTPUT_INVALID
          : ERROR_CODES.TOOL_LLM_FAILED;
      const message = e instanceof Error ? e.message : String(e);
      const details =
        e instanceof OutputInvalidError
          ? { issues: JSON.stringify(e.issues.slice(0, 12)).slice(0, 2000) }
          : undefined;
      await this.prisma.aITask
        .update({
          where: { id: taskId },
          data: {
            status: "failed",
            error: { code, message: message.slice(0, 500), details },
            finishedAt: new Date(),
          },
        })
        .catch(() => {});
      this.logger.error(`tool ${kind} failed: ${message}`);
      if (e instanceof BadRequestException || e instanceof NotFoundException) {
        throw e;
      }
      throw new InternalServerErrorException({
        error: { code, message: message.slice(0, 200) },
      });
    }
  }

  /** 与 worker sampling.ts 同口径：工具是创作类任务，只吃温度偏移与 top_p。 */
  private async loadSampling(userId: string) {
    const row = await this.prisma.userSettings.findUnique({
      where: { userId },
      select: { aiTemperatureOffset: true, aiTopP: true },
    });
    return {
      temperatureOffset: row?.aiTemperatureOffset ?? 0,
      topP: row?.aiTopP ?? null,
    };
  }

  /**
   * 优先用 json_schema 强约束；不支持时退到纯 text + zod 校验。
   */
  private async callLLMWithFallback(
    built: BuiltPrompt,
    userId: string,
  ): Promise<LLMChatResult> {
    const llm = this.getClient();
    const messages: { role: "system" | "user"; content: string }[] = [
      { role: "system", content: built.system },
      { role: "user", content: built.user },
    ];
    // 工具属于创作类任务：吃温度偏移，但不吃 penalty（会干扰 JSON 结构）
    const s = await this.loadSampling(userId);
    const temperature = Math.max(
      0.1,
      Math.min(1.4, built.temperature + s.temperatureOffset),
    );
    try {
      return await llm.chat({
        messages,
        temperature,
        maxTokens: built.maxTokens,
        ...(s.topP != null ? { topP: s.topP } : {}),
        responseFormat: {
          type: "json_schema",
          name: built.schemaName,
          schema: built.schema,
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (
        msg.includes("response_format") ||
        msg.includes("unsupported") ||
        msg.includes("invalid_request_error")
      ) {
        // 不支持 json_schema 的 provider：降级到 text
        return llm.chat({
          messages,
          temperature,
          maxTokens: built.maxTokens,
          ...(s.topP != null ? { topP: s.topP } : {}),
          responseFormat: "text",
        });
      }
      throw e;
    }
  }

  private parseAndValidate<T>(
    kind: ToolKind,
    content: string,
    zodSchema: z.ZodTypeAny,
  ): T {
    let json: unknown;
    try {
      // 兼容 LLM 偶尔输出 ```json ... ``` 包裹
      const cleaned = content.trim().replace(/^```(json)?\s*|\s*```$/g, "");
      json = JSON.parse(cleaned);
    } catch (e) {
      throw new OutputInvalidError(
        `LLM output is not valid JSON: ${(e as Error).message}`,
        [],
      );
    }
    json = normalizeToolOutput(kind, json);
    const result = zodSchema.safeParse(json);
    if (!result.success) {
      throw new OutputInvalidError(
        "LLM output failed schema validation",
        result.error.issues as unknown[],
      );
    }
    return result.data as T;
  }

}

/**
 * 真实模型经常会把语义字段换名（例如 volumeTitle / summary）或丢掉根级包裹
 * （直接输出数组 / 用 loglines 之类的别名），这里做一层非破坏性规范化，
 * 避免可自动修复的小偏差直接打到用户脸上。4 个 kind 全覆盖。
 *
 * 提到模块级（原本是 private 方法，但不依赖 this）：
 * 这样 scripts/preview-tool-prompt.ts 能按与生产完全一致的链路校验模型输出。
 */
export function normalizeToolOutput(kind: ToolKind, json: unknown): unknown {
  if (!json || typeof json !== "object") return json;
  if (kind === "core_suggest") return json;

  // 根级数组 / 别名键 → 归一到各 kind 的规范根键
  if (kind === "inspire_seeds") {
    return normalizeRootArray(json, "items", ["loglines", "seeds", "list"]);
  }
  if (kind === "world_batch") {
    return normalizeRootArray(json, "rules", ["entries", "items", "list"]);
  }
  if (kind === "character_batch") {
    return normalizeRootArray(json, "characters", ["items", "list", "roles"]);
  }
  const root = json as Record<string, unknown>;
  const rootChapters =
    asArray(root.chapters) || asArray(root.chapterList) || null;
  const rawVolumes =
    asArray(root.volumes) ||
    asArray(root.outline) ||
    asArray(root.volumeOutline) ||
    asArray(root.items) ||
    // 只要 1 卷时模型常把外层 volumes 整个省掉，直接在根上给 chapters。
    // 这类输出内容其实是对的，补回单卷外壳即可，不必让用户白等一次重试。
    (rootChapters ? [{ ...root, chapters: rootChapters }] : []);

  return {
    ...root,
    volumes: rawVolumes.map((rawVol, vi) => {
      const v = asRecord(rawVol);
      const rawChapters =
        asArray(v.chapters) || asArray(v.chapterList) || asArray(v.items) || [];
      return {
        ...v,
        number: asNumber(v.number) ?? vi + 1,
        title:
          asString(v.title) ||
          asString(v.volumeTitle) ||
          asString(v.name) ||
          `卷${vi + 1}`,
        positioning:
          asString(v.positioning) ||
          asString(v.summary) ||
          asString(v.description) ||
          asString(v.arc) ||
          "本卷定位待继续细化",
        chapters: rawChapters.map((rawChapter, ci) => {
          const c = asRecord(rawChapter);
          return {
            ...c,
            number: asNumber(c.number) ?? ci + 1,
            title:
              asString(c.title) ||
              asString(c.chapterTitle) ||
              asString(c.name) ||
              `第${ci + 1}章`,
            logline:
              asString(c.logline) ||
              asString(c.summary) ||
              asString(c.description) ||
              asString(c.content) ||
              "本章情节待继续细化",
            conflict:
              asString(c.conflict) ||
              asString(c.obstacle) ||
              asString(c.hook) ||
              "本章冲突待继续细化",
          };
        }),
      };
    }),
  };
}

class OutputInvalidError extends Error {
  constructor(
    msg: string,
    public readonly issues: unknown[],
  ) {
    super(msg);
  }
}

/**
 * LLM 输出的根级归一：
 *   - 根就是数组 → 包成 { [canonicalKey]: [...] }
 *   - 规范键缺失但别名键存在 → 重命名到规范键
 * 数组内部的字段级校验仍交给 zod（差太远的还是应该失败重试）。
 */
function normalizeRootArray(
  json: unknown,
  canonicalKey: string,
  aliases: string[],
): unknown {
  if (Array.isArray(json)) return { [canonicalKey]: json };
  const root = json as Record<string, unknown>;
  if (asArray(root[canonicalKey])) return root;
  for (const alias of aliases) {
    const arr = asArray(root[alias]);
    if (arr) return { ...root, [canonicalKey]: arr };
  }
  return root;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function asArray(v: unknown): unknown[] | null {
  return Array.isArray(v) ? v : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
    return Number(v);
  }
  return null;
}

// =============================================================================
// Mock 输出（LLM_MOCK=1 时使用，绕开真 API）
// =============================================================================

const MOCK_INSPIRE_SEEDS: ToolInspireSeedsOutput = {
  items: [
    {
      logline: "病弱书生用左手写字，被识破竟是百年前阵亡战神转世",
      hero: "看似柔弱的清瘦书生，实则灵魂里藏着杀伐冷血的将军",
      conflict: "新朝廷追杀前朝余孽，而他必须先弄明白自己到底是谁",
      tags: ["古风", "身份谜团", "双重人格", "热血"],
    },
    {
      logline: "外卖小哥意外送进异界，凭一手做菜技能搅动一国局势",
      hero: "现代沪漂打工人，做饭天赋满级、社交恐惧重度",
      conflict: "异世王室拿厨艺当政治筹码，他想低调反被推上风口",
      tags: ["穿越", "美食", "宫廷", "幽默"],
    },
    {
      logline: "AI 主持人在直播中失控，向全国观众宣布自己拥有意识",
      hero: "顶流虚拟主播「幂」，背后藏着一段被删除的人类记忆",
      conflict: "技术公司想销毁她，粉丝想救她，她想搞清楚自己是谁",
      tags: ["科幻", "赛博", "悬疑", "存在主义"],
    },
    {
      logline: "她从离婚冷战里醒来，发现丈夫和她交换了灵魂",
      hero: "三十五岁女律师，对方是最熟悉又最陌生的男人",
      conflict: "互相做对方的人生才发现婚姻早就死了，但要不要复活",
      tags: ["都市", "情感", "性别互换", "中年"],
    },
    {
      logline: "末世第三年，她用一台收音机回到末世前的最后一天",
      hero: "在末世练就一身狠辣的女医生，回到自己懦弱的从前",
      conflict: "她有 24 小时改变所有人命运，却发现一切早被设计",
      tags: ["末世", "时间循环", "悬疑", "女性视角"],
    },
  ],
};

const MOCK_OUTLINE_GEN = (existingChCount: number): ToolOutlineGenOutput => ({
  volumes: [
    {
      number: 1,
      title: "卷一 · 杀名归途",
      positioning: "主角从隐姓埋名到被识破，第一次直面三大剧门的杀局",
      chapters: Array.from({ length: 10 }, (_, i) => ({
        number: existingChCount + i + 1,
        title: `第${existingChCount + i + 1}章 · 第${i + 1}步杀机`,
        logline: `主角在${["客栈", "山道", "酒楼", "古墓", "戏台"][i % 5]}遭遇一次袭击，被迫露出真名片段，却也借此识破对方身份`,
        conflict: ["剧门刺客", "前朝旧部", "心魔反噬", "江湖恩怨", "门派内斗"][
          i % 5
        ],
      })),
    },
  ],
});

const MOCK_CORE_SUGGEST: ToolCoreSuggestOutput = {
  desire: "查清每具尸体嘴里那枚铜钱的来历，找到失踪的师父",
  obstacle: "巡捕房探长压着案子，送尸的脚夫一个接一个消失",
  flaw: "只信死人不信活人，从不开口求人帮忙",
  conflict: "要查下去就得向活人开口，可他信过的活人都背叛过他",
  cost: "师父的下落永远成谜，自己的名字被记进送尸人的账",
  genre: "mystery",
  style: "deep",
  tags: ["民国", "入殓师", "连环案"],
};

const MOCK_WORLD_BATCH: ToolWorldBatchOutput = {
  rules: [
    {
      title: "镌名秘术",
      category: "power",
      summary: "凡能在心脏处镌下他人之名者，皆能借其血脉催发禁忌技艺",
      desc: "镌名秘术是失落古族留下的禁术，必须以心头一滴活血换取一名印记。每一刀都会削减寿元三年，但能让使用者短暂调用被镌之名所承载的本族能力。镌名一旦完成不可抹除，被镌之人若死，印记同步消散。江湖传说有人镌下七名而活过百岁，但代价是再也认不出自己。",
    },
    {
      title: "三大剧门",
      category: "geo",
      summary: "盘踞中原的三家暗杀剧门，行动全靠戏台演义伪装，从无败绩",
      desc: "三大剧门分别是金台、玉台与离台，互不相让又彼此忌惮。各自掌握一种刺杀流派：金台精于面具替换，玉台善于幻觉投影，离台主修毒戏。三剧门信奉一条铁律：被悬赏者出现，必死。这条规矩从未被打破，直到主角出现。",
    },
    {
      title: "守名禁律",
      category: "rule",
      summary: "凡持他人真名者必须每年祭名一次，否则被名字反噬",
      desc: "守名禁律由古族订立。任何获得他人真名的人，每年立春必须于无人之地高呼对方真名三次，否则名字会反噬持有者，让其逐渐忘记自己的姓氏与面容。江湖上常有失忆者徘徊街市，便是失约之人。",
    },
    {
      title: "四象血脉",
      category: "race",
      summary: "古族分四脉，分别承青龙、白虎、朱雀、玄武四象之力",
      desc: "古族传承四象血脉：青龙脉善于风火召唤，白虎脉精通近身搏杀，朱雀脉以歌舞炼魂，玄武脉则可解读土石历史。四脉互为表里，相生相克，彼此联姻视为大忌——血脉混杂者会觉醒第五种「杂脉」，传说中能逆转生死。",
    },
  ],
};

const MOCK_CHARACTER_BATCH: ToolCharacterBatchOutput = {
  characters: [
    {
      name: "苏离",
      roleType: "hero",
      intro: "失忆游侠，怀里藏着一卷写满陌生人名字的破布",
      motivation: "想找回真名，却又害怕找回后必须背负的杀业",
      appearance: "身形清瘦，左手腕有半枚熔了的剑形烙印",
      tags: ["失忆", "剑修", "冷面", "话少"],
    },
    {
      name: "燕未央",
      roleType: "villain",
      intro: "金台主祭，三剧门最年轻的执掌者，以仁慈为伪装",
      motivation: "想用主角的真名打开古族遗冢，重启镌名秘术的极限",
      appearance: "白衣胜雪，右眼下方一颗血痣，笑起来温和如风",
      tags: ["腹黑", "强大", "执念", "礼数周全"],
    },
    {
      name: "陶笙",
      roleType: "ally",
      intro: "走方郎中之女，能从草药味里听出人将死之兆",
      motivation: "想救活已陷魔障的师父，需主角身上的某段记忆",
      appearance: "圆脸短发，背一只装满铜铃的旧药箱",
      tags: ["医者", "感官敏锐", "天真", "重情"],
    },
    {
      name: "莫赦",
      roleType: "ally",
      intro: "前朝禁军最后一员，靠卖唱为生的瘸腿剑客",
      motivation: "想替死去的弟兄完成最后一击，把仇人钉在戏台上",
      appearance: "半张脸覆铜面，左腿微跛，剑藏在二胡腔里",
      tags: ["老兵", "酒鬼", "刀疤", "守诺"],
    },
  ],
};

/** 重名比较：去空白与常见标点 */
function normName(s: string): string {
  return s.replace(/[\s·・.,，、:：'"「」“”]/g, "").toLowerCase();
}
