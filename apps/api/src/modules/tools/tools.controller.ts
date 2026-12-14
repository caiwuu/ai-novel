import { Body, Controller, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { ToolsService } from "./tools.service";
import {
  ERROR_CODES,
  type ToolCharacterBatchInput,
  type ToolInspireSeedsInput,
  type ToolKind,
  type ToolOutlineGenInput,
  type ToolRunResponse,
  type ToolWorldBatchInput,
} from "@ai-novel/shared";
import { BadRequestException } from "@nestjs/common";

const VALID_KINDS = new Set<ToolKind>([
  "inspire_seeds",
  "outline_gen",
  "world_batch",
  "character_batch",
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
      case "inspire_seeds":
        return this.svc.runInspireSeeds(userId, body as ToolInspireSeedsInput);
      case "outline_gen":
        return this.svc.runOutlineGen(userId, body as ToolOutlineGenInput);
      case "world_batch":
        return this.svc.runWorldBatch(userId, body as ToolWorldBatchInput);
      case "character_batch":
        return this.svc.runCharacterBatch(
          userId,
          body as ToolCharacterBatchInput,
        );
    }
  }
}
