import type { Request } from "express";

/**
 * 请求级 tenant 上下文。
 * 单机模式：固定 'local'。
 * SaaS 模式：从 JWT 解出 sub。
 *
 * 任何 service 都通过 ctx.userId 取，避免下游漏写 where 子句。
 */
export interface TenantContext {
  userId: string;
  isLocal: boolean;
}

/**
 * 通过 (req as any).tenant 读写，避免 express types module augmentation
 * 在 monorepo 中产生的类型解析问题。
 */
type RequestWithTenant = Request & { tenant?: TenantContext };

export function setTenant(req: Request, ctx: TenantContext): void {
  (req as RequestWithTenant).tenant = ctx;
}

export function getTenant(req: Request): TenantContext {
  const tenant = (req as RequestWithTenant).tenant;
  if (!tenant) {
    throw new Error("TenantContext not initialized — TenantGuard missing?");
  }
  return tenant;
}
