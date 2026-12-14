import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateIf,
} from "class-validator";

export class CreateChapterDto {
  @IsOptional()
  @IsString()
  volumeId?: string;

  @IsOptional()
  @IsString()
  @Length(0, 60)
  title?: string;

  // 与 UpdateChapterDto.goal 保持同一上限：同一个字段在两个入口有不同限制，
  // 会出现"新建时粘贴 600 字被拒、换个入口改同一字段却能存"的不自洽
  @IsOptional()
  @IsString()
  @Length(0, 1000)
  goal?: string | null;

  @IsOptional()
  @IsString()
  insertAfter?: string;
}

export class UpdateChapterDto {
  @IsOptional()
  @IsString()
  @Length(1, 60)
  title?: string;

  @IsOptional()
  @IsIn(["planned", "draft", "writing", "done"])
  status?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsIn(["warn", "fire"], { each: true })
  flags?: string[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 1000)
  goal?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 4000)
  summary?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 4000)
  digest?: string | null;

  /**
   * ProseMirror JSON。结构由 prosemirror.ts 二次校验。
   * 允许 null（清空正文）；显式 undefined（不传该字段）则跳过更新。
   */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsObject()
  contentJson?: unknown;

  /**
   * 乐观锁版本号（由 GET /chapters/:id 返回，PATCH 必传）。
   */
  @IsInt()
  @Min(1)
  version!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600)
  activeSeconds?: number;
}

export class CreateChapterRevisionDto {
  /** 缺省按 manual 处理：只有前端 AI 流程会显式传 pre_ai */
  @IsOptional()
  @IsIn(["manual", "pre_ai", "pre_restore"])
  reason?: "manual" | "pre_ai" | "pre_restore";

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 120)
  note?: string | null;
}

/**
 * 场景元信息。只开放作者填的字段——
 * order / plainText / wordCount 由正文里的 sceneBreak 节点派生（见 scene-sync.ts），
 * 允许外部写入会让场景顺序和正文打架。
 */
export class UpdateSceneDto {
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 60)
  title?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  povCharacterId?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 60)
  location?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 60)
  storyTime?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 200)
  goal?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 200)
  outcome?: string | null;
}

export class MoveSceneDto {
  /** 目标章节；与源章相同即为同章调序 */
  @IsString()
  targetChapterId!: string;

  /** 插入到目标章的第几场之前（0 = 放到最前）。越界会被夹到合法范围 */
  @IsInt()
  @Min(0)
  targetIndex!: number;
}
