"use client";

import { useMemo, useState } from "react";
import type { CrossWorkWorldEntryItem } from "@ai-novel/shared";
import { timelineSortKey } from "@/lib/timeline";

/**
 * L1 跨作品时间线：横向时间轴，每部作品一行。
 * 用途（需求 C 附录）：一眼看出"这两部作品都用过 1840 年这个节点"。
 *
 * 年代是自由文本：能解析出数字的按数值摆位（同一把尺子），解析不了的在行尾单列，不硬塞位置。
 */
export function CrossWorkTimeline({
  items,
  onJump,
}: {
  items: CrossWorkWorldEntryItem[];
  onJump: (it: CrossWorkWorldEntryItem) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);

  const { rows, min, max, ticks } = useMemo(() => {
    const keyed = items.map((it) => ({ it, k: timelineSortKey(it.timelineYear) }));
    const ks = keyed.map((x) => x.k).filter((k): k is number => k != null);
    const lo = ks.length ? Math.min(...ks) : 0;
    const hi = ks.length ? Math.max(...ks) : 1;
    const span = hi - lo || 1;
    const byWork = new Map<string, { title: string; color: string; placed: typeof keyed; loose: typeof keyed }>();
    for (const x of keyed) {
      const row = byWork.get(x.it.workId) ?? { title: x.it.workTitle, color: x.it.workCoverColor, placed: [], loose: [] };
      (x.k == null ? row.loose : row.placed).push(x);
      byWork.set(x.it.workId, row);
    }
    // 5 个刻度，取整到便于阅读的值
    const t = Array.from({ length: 5 }, (_, i) => Math.round(lo + (span * i) / 4));
    return { rows: [...byWork.entries()], min: lo, max: hi, ticks: t };
  }, [items]);

  const pct = (k: number) => (max === min ? 50 : ((k - min) / (max - min)) * 100);

  return (
    <div className="p-4 space-y-3">
      <div className="relative ml-[140px] mr-4 h-5 border-b border-border text-[10.5px] text-text-mute">
        {ticks.map((t, i) => (
          <span key={i} className="absolute -translate-x-1/2 bottom-1" style={{ left: `${(i / 4) * 100}%` }}>
            {t}
          </span>
        ))}
      </div>
      {rows.map(([workId, r]) => (
        <div key={workId} className="flex items-start gap-3">
          <div className="w-[128px] shrink-0 flex items-center gap-1.5 pt-1.5">
            <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: r.color }} />
            <span className="text-[12px] text-text truncate" title={r.title}>
              {r.title}
            </span>
          </div>
          <div className="flex-1 min-w-0">
            <div className="relative h-8 mr-4 rounded bg-bg/60">
              {r.placed.map(({ it, k }) => (
                <button
                  key={it.id}
                  onClick={() => onJump(it)}
                  onMouseEnter={() => setHover(it.id)}
                  onMouseLeave={() => setHover(null)}
                  className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3 h-3 rounded-full border-2 border-panel hover:scale-150 transition-transform"
                  style={{ left: `${pct(k!)}%`, background: r.color }}
                  aria-label={`${it.timelineYear} · ${it.title}`}
                >
                  {hover === it.id && (
                    <span className="absolute left-1/2 -translate-x-1/2 bottom-5 whitespace-nowrap z-10 px-2 py-1 rounded-md bg-text text-panel text-[11px] shadow">
                      {it.timelineYear} · {it.title}（{r.title}）
                    </span>
                  )}
                </button>
              ))}
            </div>
            {r.loose.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1 text-[10.5px] text-text-mute">
                <span>年代未能定位：</span>
                {r.loose.map(({ it }) => (
                  <button key={it.id} onClick={() => onJump(it)} className="px-1.5 rounded bg-bg hover:text-brand">
                    {it.timelineYear?.trim() || "未填"} · {it.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ))}
      <p className="text-[11px] text-text-mute">
        横轴按年代里的数字摆位（「前 / 年前」记为负），所有作品共用一把尺子；文字年代（如「上古」）列在各行下方。
      </p>
    </div>
  );
}
