import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

const ROLE_TYPES = ["hero", "heroine", "villain", "ally", "mystery", "other"] as const;
const RULE_CATEGORIES = ["power", "race", "geo", "rule", "history"] as const;

class OnboardingRuleDraftDto {
  @IsIn(RULE_CATEGORIES as unknown as string[])
  category!: string;

  @IsString()
  @MaxLength(80)
  title!: string;

  @IsString()
  @MaxLength(500)
  summary!: string;

  @IsString()
  @MaxLength(2000)
  desc!: string;

  @IsOptional()
  selected?: boolean;
}

class OnboardingCharacterDraftDto {
  @IsString()
  @MaxLength(80)
  name!: string;

  @IsIn(ROLE_TYPES as unknown as string[])
  roleType!: string;

  @IsString()
  @MaxLength(500)
  intro!: string;

  @IsString()
  @MaxLength(500)
  motivation!: string;

  @IsString()
  @MaxLength(500)
  appearance!: string;

  @IsArray()
  @IsString({ each: true })
  tags!: string[];

  @IsOptional()
  selected?: boolean;
}

class OnboardingOutlineDraftDto {
  @IsString()
  @MaxLength(2000)
  act1!: string;

  @IsString()
  @MaxLength(2000)
  act2!: string;

  @IsString()
  @MaxLength(2000)
  act3!: string;
}

export class UpdateOnboardingDto {
  @IsOptional() @IsInt() @Min(1) @Max(5) step?: number;
  @IsOptional() @IsString() @MaxLength(200) oneLiner?: string | null;
  @IsOptional() @IsString() @MaxLength(500) desire?: string | null;
  @IsOptional() @IsString() @MaxLength(500) obstacle?: string | null;
  @IsOptional() @IsString() @MaxLength(500) flaw?: string | null;
  @IsOptional() @IsString() @MaxLength(500) conflict?: string | null;
  @IsOptional() @IsString() @MaxLength(500) cost?: string | null;
  @IsOptional() @IsString() @MaxLength(40) genre?: string | null;
  @IsOptional() @IsArray() @IsString({ each: true }) labels?: string[];
  @IsOptional() @IsString() @MaxLength(40) style?: string | null;

  @IsOptional() @IsArray() @IsString({ each: true }) generatedTitles?: string[];
  @IsOptional() @IsString() @MaxLength(800) generatedSummary?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OnboardingRuleDraftDto)
  generatedRules?: OnboardingRuleDraftDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OnboardingCharacterDraftDto)
  generatedChars?: OnboardingCharacterDraftDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingOutlineDraftDto)
  generatedOutline?: OnboardingOutlineDraftDto | null;
}

export class CommitOnboardingDto {
  @IsString()
  @MaxLength(80)
  title!: string;

  @IsOptional()
  @IsInt()
  @Min(10_000)
  @Max(10_000_000)
  targetWords?: number;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  selectedCharIndices?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  selectedRuleIndices?: number[];
}
