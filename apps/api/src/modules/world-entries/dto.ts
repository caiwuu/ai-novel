import {
  IsArray,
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
}

export class UpdateWorldEntryDto {
  @IsOptional() @IsIn(CATEGORIES) category?: string;
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @IsString() @MaxLength(500) summary?: string;
  @IsOptional() @IsString() @MaxLength(4000) desc?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) rules?: string[];
  @IsOptional() pinned?: boolean;
  @IsOptional() forbidden?: boolean;
}
