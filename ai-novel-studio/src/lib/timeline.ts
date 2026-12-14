/**
 * 世界观「时间线」：历史条目按年代排序。
 *
 * 年代是作者手填的自由文本，所以排序是尽力而为：
 *   - 「公元前 300 年」「前300」「-300」 → -300
 *   - 「300 年前」「三百年前」 → 相对"现在"的负值（-300），排在 0 年之前
 *   - 「断灵纪元 12 年」「1840」「天启三年」 → 取出的第一个数字（含中文数字）
 *   - 「今年」「现在」「当下」 → 0（故事的现在）
 *   - 认不出数字的排在最后，保持作者录入顺序
 */

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

/** 解析「三百二十」「十二」「一千零八」这类中文数字；解析失败返回 null */
function parseCnNumber(s: string): number | null {
  let total = 0;
  let section = 0;
  let num = 0;
  let seen = false;
  for (const ch of s) {
    if (ch in CN_DIGITS) {
      num = CN_DIGITS[ch];
      seen = true;
    } else if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch];
      if (unit === 10000) {
        total += (section + num) * unit;
        section = 0;
      } else {
        section += (num || 1) * unit;
      }
      num = 0;
      seen = true;
    } else {
      break;
    }
  }
  return seen ? total + section + num : null;
}

export function timelineSortKey(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  // 「今年 / 现在 / 当下」= 故事的现在，记为 0：排在「十年前」之后
  if (/^(今年|今|现在|当下|本年|此时)/.test(s)) return 0;
  const bc = /^(公元前|前|BC|B\.C\.)\s*/i.test(s) || /^-\s*\d/.test(s);
  const ago = /年前|years? ago/i.test(s);
  let n: number | null = null;
  const m = s.match(/\d+(\.\d+)?/);
  if (m) n = Number(m[0]);
  else {
    const cn = s.match(/[零〇一二两三四五六七八九十百千万]+/);
    if (cn) n = parseCnNumber(cn[0]);
  }
  if (n == null) return null;
  return bc || ago ? -n : n;
}

/** 按年代升序；认不出的放最后并保持原顺序 */
export function sortByTimeline<T extends { timelineYear: string | null }>(items: T[]): T[] {
  return items
    .map((it, i) => ({ it, i, k: timelineSortKey(it.timelineYear) }))
    .sort((a, b) => {
      if (a.k == null && b.k == null) return a.i - b.i;
      if (a.k == null) return 1;
      if (b.k == null) return -1;
      return a.k - b.k || a.i - b.i;
    })
    .map((x) => x.it);
}

/** 条目文本里提到的角色（名字或别名，≥2 字，与正文出场识别同口径） */
export function involvedCharacters(
  text: string,
  chars: { id: string; name: string; aliases?: string[] }[],
): { id: string; name: string }[] {
  if (!text) return [];
  return chars.filter((c) =>
    [c.name, ...(c.aliases ?? [])].some((n) => n && n.length >= 2 && text.includes(n)),
  );
}
