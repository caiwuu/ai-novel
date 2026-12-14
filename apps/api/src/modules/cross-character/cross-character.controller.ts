import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { getTenant } from "../../common/tenant-context";
import { CrossCharacterService } from "./cross-character.service";
import type {
  CharacterRoleType,
  CloneCharacterInput,
  CrossWorkCharacterItem,
  CursorPage,
} from "@ai-novel/shared";

@Controller()
export class CrossCharacterController {
  constructor(private readonly svc: CrossCharacterService) {}

  /** 跨作品角色列表 */
  @Get("users/me/characters")
  list(
    @Req() req: Request,
    @Query("workId") workId: string | undefined,
    @Query("roleType") roleType: CharacterRoleType | undefined,
    @Query("q") q: string | undefined,
    @Query("cursor") cursor: string | undefined,
    @Query("limit") limit: string | undefined,
  ): Promise<CursorPage<CrossWorkCharacterItem>> {
    const { userId } = getTenant(req);
    return this.svc.list(userId, {
      workId,
      roleType,
      q,
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  /** 对比模式：传 ids 逗号分隔，最多 4 个 */
  @Get("users/me/characters/compare")
  compare(
    @Req() req: Request,
    @Query("ids") idsStr: string | undefined,
  ): Promise<CrossWorkCharacterItem[]> {
    const { userId } = getTenant(req);
    const ids = (idsStr ?? "").split(",").filter(Boolean).slice(0, 4);
    return this.svc.compare(userId, ids);
  }

  /** 跨作品复制角色 */
  @Post("characters/:id/clone")
  clone(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: CloneCharacterInput,
  ): Promise<{ id: string }> {
    const { userId } = getTenant(req);
    return this.svc.clone(userId, id, body);
  }
}
