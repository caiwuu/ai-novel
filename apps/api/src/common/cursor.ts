/**
 * 列表游标的编解码。
 *
 * 格式是 `<createdAt ISO>_<id>`，**必须按第一个下划线切分**：
 * 业务主键自带前缀（`ins_01J…`、`t_01J…_para`）本身含下划线，而
 * `Date#toISOString()` 的输出不含，所以按最后一个下划线切会把 id 的一部分
 * 划进日期串里，`new Date()` 得到 Invalid Date，翻页请求直接失败。
 *
 * 置顶类列表（灵感库 / 素材库）按 `(pinned desc, createdAt desc, id desc)` 排序，
 * 游标必须覆盖完整排序键，否则「比分页边界更旧的置顶项」会同时满足
 * 第一页的 pinned 优先与第二页的 createdAt 过滤，在两页里各出现一次。
 */

export interface ListCursor {
  createdAt: Date;
  id: string;
}

export interface PinnedListCursor extends ListCursor {
  pinned: boolean;
}

export function encodeCursor(row: { createdAt: Date; id: string }): string {
  return `${row.createdAt.toISOString()}_${row.id}`;
}

export function decodeCursor(raw: string | undefined | null): ListCursor | null {
  if (!raw) return null;
  const sep = raw.indexOf("_");
  if (sep <= 0) return null;
  const createdAt = new Date(raw.slice(0, sep));
  const id = raw.slice(sep + 1);
  if (!id || Number.isNaN(createdAt.getTime())) return null;
  return { createdAt, id };
}

/** `(createdAt desc, id desc)` 排序下"排在游标之后"的条件 */
export function cursorFilter(c: ListCursor): Array<Record<string, unknown>> {
  return [
    { createdAt: { lt: c.createdAt } },
    { createdAt: c.createdAt, id: { lt: c.id } },
  ];
}

export function encodePinnedCursor(row: {
  pinned: boolean;
  createdAt: Date;
  id: string;
}): string {
  return `${row.pinned ? "1" : "0"}_${row.createdAt.toISOString()}_${row.id}`;
}

export function decodePinnedCursor(
  raw: string | undefined | null,
): PinnedListCursor | null {
  if (!raw) return null;
  const sep = raw.indexOf("_");
  if (sep !== 1 || (raw[0] !== "0" && raw[0] !== "1")) return null;
  const rest = decodeCursor(raw.slice(2));
  return rest ? { ...rest, pinned: raw[0] === "1" } : null;
}

/** `(pinned desc, createdAt desc, id desc)` 排序下"排在游标之后"的条件 */
export function pinnedCursorFilter(
  c: PinnedListCursor,
): Array<Record<string, unknown>> {
  return [
    // pinned desc：游标停在置顶区时，所有非置顶项都排在它后面
    ...(c.pinned ? [{ pinned: false }] : []),
    { pinned: c.pinned, createdAt: { lt: c.createdAt } },
    { pinned: c.pinned, createdAt: c.createdAt, id: { lt: c.id } },
  ];
}
