import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

/**
 * /tools/:kind 的四种入参。
 * controller 按 kind 手动 plainToInstance + validate（同一路由不同 body，全局 ValidationPipe 管不到），
 * 之前 body 直接 `as` 强转，畸形入参（如 composition 传成对象）会在 service 里 500。
 */

const ROLE_TYPES = ["hero", "heroine", "villain", "ally", "mystery", "other"];
const WORLD_CATEGORIES = ["power", "race", "geo", "rule", "history"];

export class InspireSeedsDto {
  @IsOptional() @IsString() @MaxLength(40) genre?: string;
  @IsOptional() @IsString() @MaxLength(40) tone?: string;
  /** 宽容：逗号/顿号/空白分隔的字符串也接受 */
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === "string" ? value.split(/[,，、\s]+/).filter(Boolean) : value,
  )
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(20, { each: true })
  keywords?: string[];
  @IsOptional() @IsInt() @Min(1) @Max(8) count?: number;
}

export class OutlineGenDto {
  @IsString() @MaxLength(64) workId!: string;
  @IsOptional() @IsInt() @Min(1) @Max(3) volumeCount?: number;
  @IsOptional() @IsInt() @Min(1) @Max(30) chaptersPerVolume?: number;
  @IsOptional() @IsString() @MaxLength(500) hint?: string;
}

export class CoreSuggestDto {
  @IsString() @MinLength(6) @MaxLength(300) oneLiner!: string;
}

export class WorldBatchDto {
  @IsOptional() @IsString() @MaxLength(64) workId?: string;
  @IsOptional() @IsString() @MaxLength(40) genre?: string;
  @IsOptional() @IsString() @MaxLength(200) theme?: string;
  @IsOptional() @IsInt() @Min(1) @Max(12) count?: number;
  @IsOptional()
  @IsArray()
  @IsIn(WORLD_CATEGORIES, { each: true })
  categories?: ("power" | "race" | "geo" | "rule" | "history")[];
}

class CompositionItemDto {
  @IsIn(ROLE_TYPES) roleType!: "hero" | "heroine" | "villain" | "ally" | "mystery" | "other";
  @IsInt() @Min(0) @Max(20) count!: number;
}

export class CharacterBatchDto {
  @IsOptional() @IsString() @MaxLength(64) workId?: string;
  @IsOptional() @IsString() @MaxLength(40) genre?: string;
  @IsOptional() @IsString() @MaxLength(500) hint?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => CompositionItemDto)
  composition?: CompositionItemDto[];
}
