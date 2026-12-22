import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Length, MaxLength, Min, ValidateIf, ValidateNested } from "class-validator";

export class CreateImpactDto {
  @IsString() @Length(4, 1000) ask!: string;
  @IsOptional() @IsString() chapterId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsInt({ each: true }) @Min(0, { each: true }) paragraphs?: number[];
}

export class UpdateImpactFeedbackDto {
  @IsOptional() @IsString() @MaxLength(400) itemId?: string;
  @IsOptional() @ValidateIf((o: UpdateImpactFeedbackDto) => o.verdict !== null) @IsIn(["yes", "no"]) verdict?: "yes" | "no" | null;
  @IsOptional() @IsString() @MaxLength(4000) missed?: string;
}

class ManuscriptChapterDto {
  @IsString() @MaxLength(60) volume!: string;
  @IsString() @Length(1, 60) title!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50_000) @IsString({ each: true }) paragraphs!: string[];
}

export class ImportManuscriptDto {
  @IsString() @Length(1, 60) title!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => ManuscriptChapterDto)
  chapters!: ManuscriptChapterDto[];
}
