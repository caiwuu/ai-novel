import { IsBoolean, IsIn, IsOptional, IsString } from "class-validator";

const FORMATS = ["txt", "markdown", "epub", "pdf", "report_pdf"] as const;
const SCOPES = ["full", "volume", "chapter"] as const;

export class CreateExportDto {
  @IsIn(FORMATS as unknown as string[])
  format!: (typeof FORMATS)[number];

  @IsOptional()
  @IsIn(SCOPES as unknown as string[])
  scope?: (typeof SCOPES)[number];

  @IsOptional()
  @IsString()
  scopeId?: string;

  @IsOptional()
  @IsBoolean()
  includeAnnotations?: boolean;

  @IsOptional()
  @IsBoolean()
  includeAiMarks?: boolean;
}
