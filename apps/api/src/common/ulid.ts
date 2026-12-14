import { ulid } from "ulid";

/**
 * 生成业务主键 ID（§0.3：ULID）。
 * 可选前缀让肉眼分辨资源类型，如 newId("w") -> "w_01J..."
 */
export function newId(prefix?: string): string {
  const id = ulid();
  return prefix ? `${prefix}_${id}` : id;
}
