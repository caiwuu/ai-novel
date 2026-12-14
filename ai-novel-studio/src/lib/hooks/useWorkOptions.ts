"use client";

import { useEffect, useState } from "react";
import { apiWorks, type WorkSummary } from "@/lib/api";

/** 后端 /works 的 limit 硬上限是 50，作品更多时必须靠 cursor 续拉。 */
const PAGE_LIMIT = 50;
/** 兜底：不让一个坏掉的 cursor 把下拉框拉成死循环。 */
const MAX_PAGES = 6;

export interface WorkOptions {
  works: WorkSummary[];
  /** 拉取失败。下拉框只剩「全部」时必须说出原因，否则用户以为自己没有作品。 */
  error: boolean;
}

/**
 * L1 页面筛选栏里的「作品」下拉数据源。
 *
 * 五个 L1 页面原本各写一份 `apiWorks.list({ limit: 50 }).catch(() => {})`：
 * 失败处理不一致，而且作品超过 50 部时下拉会静默缺项。
 */
export function useWorkOptions(): WorkOptions {
  const [works, setWorks] = useState<WorkSummary[]>([]);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const all: WorkSummary[] = [];
      let cursor: string | undefined;
      try {
        for (let i = 0; i < MAX_PAGES; i++) {
          const page = await apiWorks.list({ cursor, limit: PAGE_LIMIT });
          all.push(...page.items);
          if (!page.nextCursor) break;
          cursor = page.nextCursor;
        }
        if (!alive) return;
        setWorks(all);
        setError(false);
      } catch {
        if (!alive) return;
        // 已经拉到的部分照常可选，比整个下拉空着强
        setWorks(all);
        setError(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  return { works, error };
}
