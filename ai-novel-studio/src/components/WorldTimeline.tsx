"use client";

import { useEffect, useMemo, useState } from "react";
import type { CharacterSummary, WorldEntrySummary } from "@ai-novel/shared";
import { apiCharacters } from "@/lib/api";
import { involvedCharacters, sortByTimeline } from "@/lib/timeline";

/**
 * 「历史 & 时间线」条目的竖向时间轴：年代 / 事件 / 涉及人物。
 * 涉及人物与正文出场识别同口径——条目文本里写到了角色名或别名就算。
 */
export function WorldTimeline({
  entries,
  workId,
  compact = false,
  onView,
}: {
  entries: WorldEntrySummary[];
  workId?: string;
  compact?: boolean;
  onView?: (e: WorldEntrySummary) => void;
}) {
  const [chars, setChars] = useState<CharacterSummary[]>([]);
  useEffect(() => {
    if (!workId) return;
    let alive = true;
    apiCharacters
      .list(workId)
      .then((rs) => alive && setChars(rs))
      .catch(() => {
        // 人物只是附加信息，拉不到就不显示
      });
    return () => {
      alive = false;
    };
  }, [workId]);

  const sorted = useMemo(() => sortByTimeline(entries), [entries]);
  const missing = sorted.filter((e) => !e.timelineYear?.trim()).length;

  return (
    <div>
      {missing > 0 && (
        <div className={`text-text-mute mb-2 ${compact ? "text-[11px]" : "text-[11.5px]"}`}>
          {missing} 条没有填年代，排在最后。在世界观页编辑条目可补上。
        </div>
      )}
      <ol className="relative border-l border-border ml-2">
        {sorted.map((e) => {
          const who = involvedCharacters(`${e.title}\n${e.summary ?? ""}\n${e.desc ?? ""}`, chars);
          return (
            <li key={e.id} className={`relative pl-4 ${compact ? "pb-3" : "pb-4"} last:pb-0`}>
              <span className="absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full bg-panel border-2 border-brand" />
              <div className={`text-brand font-medium ${compact ? "text-[11px]" : "text-[12px]"}`}>
                {e.timelineYear?.trim() || <span className="text-text-mute font-normal">年代未填</span>}
              </div>
              <button
                type="button"
                onClick={() => onView?.(e)}
                disabled={!onView}
                className={`block text-left text-text font-medium hover:text-brand disabled:hover:text-text ${compact ? "text-[12.5px]" : "text-[13px]"}`}
              >
                {e.title}
                {e.forbidden && (
                  <span className="ml-1.5 text-[10px] px-1 py-px rounded bg-danger/10 text-danger align-middle">禁忌</span>
                )}
              </button>
              {e.summary && (
                <p className={`text-text-soft leading-relaxed mt-0.5 ${compact ? "text-[11.5px] line-clamp-2" : "text-[12px]"}`}>
                  {e.summary}
                </p>
              )}
              {who.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1">
                  {who.map((c) => (
                    <span key={c.id} className="text-[10.5px] px-1.5 py-px rounded bg-bg text-text-soft">
                      {c.name}
                    </span>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
