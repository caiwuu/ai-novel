import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

const CATEGORIES = ["power", "race", "geo", "rule", "history"];

export class CreateWorldEntryDto {
  @IsIn(CATEGORIES) category!: string;
  @IsString() @MaxLength(80) title!: string;
  @IsOptional() @IsString() @MaxLength(500) summary?: string;
  @IsOptional() @IsString() @MaxLength(4000) desc?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) rules?: string[];
  // 之前新建时无法直接设禁忌 / 置顶，只能建完再编辑一次
  @IsOptional() @IsBoolean() pinned?: boolean;
  @IsOptional() @IsBoolean() forbidden?: boolean;
  @IsOptional() @IsString() @MaxLength(40) timelineYear?: string;
}

export class UpdateWorldEntryDto {
  @IsOptional() @IsIn(CATEGORIES) category?: string;
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @IsString() @MaxLength(500) summary?: string;
  @IsOptional() @IsString() @MaxLength(4000) desc?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) rules?: string[];
  @IsOptional() @IsBoolean() pinned?: boolean;
  @IsOptional() @IsBoolean() forbidden?: boolean;
  @IsOptional() @IsString() @MaxLength(40) timelineYear?: string | null;
}
