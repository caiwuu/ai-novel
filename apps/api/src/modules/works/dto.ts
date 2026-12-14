import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from "class-validator";
import { COVER_COLORS, COVER_ICONS } from "@ai-novel/shared";

export class CreateWorkDto {
  @IsString()
  @Length(1, 60)
  title!: string;

  @IsOptional()
  @IsIn(COVER_COLORS as readonly string[])
  coverColor?: string;

  @IsOptional()
  @IsIn(COVER_ICONS as readonly string[])
  coverIcon?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(2_000_000)
  targetWords?: number;

  @IsOptional()
  @IsString()
  @Length(0, 200)
  oneLiner?: string;
}

export class ListWorksQueryDto {
  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @IsIn(["writing", "paused", "done"])
  status?: string;
}

/**
 * PATCH /works/:id —— 构思页五字段编辑 + 基础元信息修改。
 * 字段都可选；undefined 表示不动。null（仅五字段）表示清空。
 */
export class UpdateWorkDto {
  @IsOptional()
  @IsString()
  @Length(1, 60)
  title?: string;

  @IsOptional()
  @IsString()
  @Length(0, 40)
  genre?: string | null;

  @IsOptional()
  @IsString()
  @Length(0, 40)
  style?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(2_000_000)
  targetWords?: number;

  @IsOptional()
  @IsIn(["writing", "paused", "done"])
  status?: string;

  // 五字段：null 表示清空
  @IsOptional() @IsString() @Length(0, 500) coreDesire?: string | null;
  @IsOptional() @IsString() @Length(0, 500) coreObstacle?: string | null;
  @IsOptional() @IsString() @Length(0, 500) coreFlaw?: string | null;
  @IsOptional() @IsString() @Length(0, 500) coreConflict?: string | null;
  @IsOptional() @IsString() @Length(0, 500) coreCost?: string | null;
}
