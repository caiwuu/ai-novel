import {
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  Max,
  Min,
  ValidateIf,
} from "class-validator";

export class UpdateUserSettingsDto {
  /** 停笔多久后自动保存（秒）。上限 10 是刻意的：再长就不像"自动"保存了 */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  autoSaveInterval?: number;

  @IsOptional()
  @IsIn(["cjk_strict", "mixed"])
  wordCountMode?: "cjk_strict" | "mixed";

  /**
   * AI 续写带几章前文摘要。-1 = 全部，0 = 不带。
   * 上限 100 是防呆：再多也会被上下文预算砍掉，不如显式拒绝。
   */
  @IsOptional()
  @IsInt()
  @Min(-1)
  @Max(100)
  contextPrevChapters?: number;

  @IsOptional()
  @IsIn(["light", "dark"])
  themeMode?: "light" | "dark";

  /**
   * 创作类任务的温度偏移。上下限刻意收窄：
   * 基准温度已在 0.4-0.95 之间，再叠 ±0.4 以上就会跑到 1.3+，输出开始崩坏。
   */
  @IsOptional()
  @IsNumber()
  @Min(-0.3)
  @Max(0.4)
  aiTemperatureOffset?: number;

  /** null 表示不传 top_p，交给服务端默认 */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsNumber()
  @Min(0.1)
  @Max(1)
  aiTopP?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  aiFrequencyPenalty?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  aiPresencePenalty?: number;

  @IsOptional()
  @IsObject()
  shortcuts?: Record<string, string> | null;
}
