import { Body, Controller, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { ToolsService } from "./tools.service";
import {
  ERROR_CODES,
  type ToolCharacterBatchInput,
  type ToolCoreSuggestInput,
  type ToolInspireSeedsInput,
  type ToolKind,
  type ToolOutlineGenInput,
  type ToolRunResponse,
  type ToolWorldBatchInput,
} from "@ai-novel/shared";
import { BadRequestException } from "@nestjs/common";
import { plainToInstance, type ClassConstructor } from "class-transformer";
import { validateSync } from "class-validator";
import {
  CharacterBatchDto,
  CoreSuggestDto,
  InspireSeedsDto,
  OutlineGenDto,
  WorldBatchDto,
} from "./dto";

/** 与全局 ValidationPipe 同口径（whitelist + forbidNonWhitelisted），错误形状也一致 */
function validateBody<T extends object>(cls: ClassConstructor<T>, body: unknown): T {
  const inst = plainToInstance(cls, body ?? {}, { enableImplicitConversion: true });
  const errs = validateSync(inst, { whitelist: true, forbidNonWhitelisted: true });
  if (errs.length) {
    const issues: string[] = [];
    const walk = (list: typeof errs, prefix = "") => {
      for (const e of list) {
        for (const m of Object.values(e.constraints ?? {})) issues.push(prefix + m);
        if (e.children?.length) walk(e.children, `${prefix}${e.property}.`);
      }
    };
    walk(errs);
    throw new BadRequestException({
      error: { code: ERROR_CODES.VALIDATION_FAILED, message: issues[0] ?? "Validation failed", details: { issues } },
    });
  }
  return inst;
}

const VALID_KINDS = new Set<ToolKind>([
  "inspire_seeds",
  "outline_gen",
  "world_batch",
  "character_batch",
  "core_suggest",
]);

@Controller("tools")
export class ToolsController {
  constructor(private readonly svc: ToolsService) {}

  /**
   * §M7.3 工作台 4 卡统一入口。
   * - kind 路径参数严格校验
   * - body 由 service 层解构（每个 kind 的 input shape 不同）
   * - 同步执行，10-30s 内返结果（不入 BullMQ）
   */
  @Post(":kind")
  async run(
    @Req() req: Request,
    @Param("kind") kind: string,
    @Body() body: unknown,
  ): Promise<ToolRunResponse> {
    if (!VALID_KINDS.has(kind as ToolKind)) {
      throw new BadRequestException({
        error: {
          code: ERROR_CODES.TOOL_KIND_INVALID,
          message: `unknown tool kind: ${kind}`,
        },
      });
    }
    const { userId } = getTenant(req);
    const k = kind as ToolKind;
    switch (k) {
      case "core_suggest":
        return this.svc.runCoreSuggest(userId, validateBody(CoreSuggestDto, body) as ToolCoreSuggestInput);
      case "inspire_seeds":
        return this.svc.runInspireSeeds(userId, validateBody(InspireSeedsDto, body) as ToolInspireSeedsInput);
      case "outline_gen":
        return this.svc.runOutlineGen(userId, validateBody(OutlineGenDto, body) as ToolOutlineGenInput);
      case "world_batch":
        return this.svc.runWorldBatch(userId, validateBody(WorldBatchDto, body) as ToolWorldBatchInput);
      case "character_batch":
        return this.svc.runCharacterBatch(
          userId,
          validateBody(CharacterBatchDto, body) as ToolCharacterBatchInput,
        );
    }
  }
}
