import {
  IsBoolean,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

const ROLE_TYPES = ["hero", "heroine", "villain", "ally", "mystery", "other"];

export class CreateCharacterDto {
  @IsString()
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsIn(ROLE_TYPES)
  roleType?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  aliases?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  age?: number;

  @IsOptional() @IsString() @MaxLength(1000) intro?: string;
  @IsOptional() @IsString() @MaxLength(500) desire?: string;
  @IsOptional() @IsString() @MaxLength(500) flaw?: string;
  @IsOptional() @IsString() @MaxLength(1000) arc?: string;
  @IsOptional() @IsString() @MaxLength(80) gradient?: string;
  @IsOptional() @IsString() @MaxLength(40) tagColor?: string;
}

export class UpdateCharacterDto {
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsIn(ROLE_TYPES) roleType?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) aliases?: string[];
  @IsOptional() @IsInt() @Min(0) @Max(1000) age?: number;
  @IsOptional() @IsString() @MaxLength(1000) intro?: string;
  @IsOptional() @IsString() @MaxLength(500) desire?: string;
  @IsOptional() @IsString() @MaxLength(500) flaw?: string;
  @IsOptional() @IsString() @MaxLength(1000) arc?: string;
  @IsOptional() @IsString() @MaxLength(80) gradient?: string;
  @IsOptional() @IsString() @MaxLength(40) tagColor?: string;
  // 弧线四项：作者手填即锁定（arcEditedAt），AI 体检不再覆盖
  @IsOptional() @IsInt() @Min(0) @Max(4) arcStage?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) arcProgress?: number;
  @IsOptional() @IsString() @MaxLength(40) currentEmotion?: string | null;
  @IsOptional() @IsString() @MaxLength(200) recentChange?: string | null;
  /** true：解除手动锁定，交还给 AI 在下次全文体检时跟踪 */
  @IsOptional() @IsBoolean() arcTrackedByAi?: boolean;
}
