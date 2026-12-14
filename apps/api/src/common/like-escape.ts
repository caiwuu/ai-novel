/**
 * PG LIKE 通配符转义（% _ \）。
 * Prisma 的 contains 底层是 `LIKE %value%` 且不转义用户输入——
 * 不处理的话搜索 "%" 会匹配所有行、"_" 会当单字符通配。
 * 所有"用户输入 → contains 查询"的地方都应过一遍这个函数。
 */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}
