import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

const STATUSES = ["planned", "active", "resolved", "dropped"];

export class CreateForeshadowDto {
  @IsString() @MaxLength(80) title!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsString() @MaxLength(60) plantedAt?: string;
  @IsOptional() @IsString() @MaxLength(60) expectedAt?: string;
  @IsOptional() @IsString() @MaxLength(60) resolvedAt?: string;
  @IsOptional() @IsIn(STATUSES) status?: string;
  @IsOptional() @IsInt() @Min(0) @Max(5) importance?: number;
}

export class UpdateForeshadowDto {
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsString() @MaxLength(60) plantedAt?: string;
  @IsOptional() @IsString() @MaxLength(60) expectedAt?: string;
  @IsOptional() @IsString() @MaxLength(60) resolvedAt?: string;
  @IsOptional() @IsIn(STATUSES) status?: string;
  @IsOptional() @IsInt() @Min(0) @Max(5) importance?: number;
}
