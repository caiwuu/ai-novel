import { Injectable } from "@nestjs/common";
import type {
  UpdateUserSettingsInput,
  UserSettingsDTO,
} from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { invalidateWordCountMode, normalizeMode, recountAll } from "../../common/word-count-mode";

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * §1.7 拉用户设置;不存在时返回默认值(不落库,省掉首次注册流程)。
   */
  async get(userId: string): Promise<UserSettingsDTO> {
    const row = await this.prisma.userSettings.findUnique({ where: { userId } });
    if (!row) {
      return defaultDTO();
    }
    return mapToDTO(row);
  }

  async update(userId: string, input: UpdateUserSettingsInput): Promise<UserSettingsDTO> {
    const data: Record<string, unknown> = {};
    if (input.autoSaveInterval !== undefined) data.autoSaveInterval = input.autoSaveInterval;
    if (input.wordCountMode !== undefined) data.wordCountMode = input.wordCountMode;
    if (input.contextPrevChapters !== undefined)
      data.contextPrevChapters = input.contextPrevChapters;
    if (input.aiTemperatureOffset !== undefined)
      data.aiTemperatureOffset = input.aiTemperatureOffset;
    // aiTopP 允许显式置 null（= 不传 top_p），所以不能用 falsy 判断
    if (input.aiTopP !== undefined) data.aiTopP = input.aiTopP;
    if (input.aiFrequencyPenalty !== undefined)
      data.aiFrequencyPenalty = input.aiFrequencyPenalty;
    if (input.aiPresencePenalty !== undefined)
      data.aiPresencePenalty = input.aiPresencePenalty;
    if (input.themeMode !== undefined) data.themeMode = input.themeMode;
    if (input.shortcuts !== undefined) data.shortcuts = input.shortcuts;

    const before =
      input.wordCountMode !== undefined
        ? normalizeMode((await this.prisma.userSettings.findUnique({ where: { userId }, select: { wordCountMode: true } }))?.wordCountMode)
        : null;

    const row = await this.prisma.userSettings.upsert({
      where: { userId },
      create: {
        userId,
        ...DEFAULT_FIELDS,
        ...data,
      },
      update: data,
    });
    if (before !== null && before !== normalizeMode(row.wordCountMode)) {
      invalidateWordCountMode(userId);
      await recountAll(this.prisma, userId, normalizeMode(row.wordCountMode));
    }
    return mapToDTO(row);
  }
}

const DEFAULT_FIELDS = {
  // 与 schema.prisma 的 @default 保持一致：语义是"停笔多久后保存"
  autoSaveInterval: 2,
  wordCountMode: "cjk_strict",
  themeMode: "light",
  contextPrevChapters: 3,
  aiTemperatureOffset: 0,
  aiFrequencyPenalty: 0,
  aiPresencePenalty: 0,
} as const;

function defaultDTO(): UserSettingsDTO {
  return {
    ...DEFAULT_FIELDS,
    aiTopP: null,
    shortcuts: null,
    updatedAt: new Date().toISOString(),
  };
}

function mapToDTO(row: {
  autoSaveInterval: number;
  wordCountMode: string;
  themeMode: string;
  contextPrevChapters: number;
  aiTemperatureOffset: number;
  aiTopP: number | null;
  aiFrequencyPenalty: number;
  aiPresencePenalty: number;
  shortcuts: unknown;
  updatedAt: Date;
}): UserSettingsDTO {
  return {
    autoSaveInterval: row.autoSaveInterval,
    wordCountMode: normalizeMode(row.wordCountMode),
    themeMode: row.themeMode as "light" | "dark",
    contextPrevChapters: row.contextPrevChapters,
    aiTemperatureOffset: row.aiTemperatureOffset,
    aiTopP: row.aiTopP,
    aiFrequencyPenalty: row.aiFrequencyPenalty,
    aiPresencePenalty: row.aiPresencePenalty,
    shortcuts: (row.shortcuts as Record<string, string> | null) ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}
