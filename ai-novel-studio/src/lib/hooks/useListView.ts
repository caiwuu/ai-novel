"use client";

import { useCallback, useEffect, useState } from "react";

export type ListView = "grid" | "list";

const STORAGE_KEY = "ai-novel:works-view";

/**
 * 作品列表的卡片/列表视图偏好。
 *
 * 工作台和「我的小说」是同一个视觉控件，之前一个默认列表、一个默认卡片，
 * 而且都只活在 useState 里，刷新就回到默认值。这里统一默认值并落到 localStorage。
 */
export function useListView(fallback: ListView = "grid"): [
  ListView,
  (v: ListView) => void,
] {
  // SSR 阶段读不到 localStorage，先用 fallback 渲染，挂载后再纠正，避免 hydration 不一致
  const [view, setView] = useState<ListView>(fallback);

  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "grid" || saved === "list") setView(saved);
  }, []);

  const update = useCallback((v: ListView) => {
    setView(v);
    try {
      window.localStorage.setItem(STORAGE_KEY, v);
    } catch {
      // 隐私模式下 localStorage 会抛，偏好丢了就丢了，不影响使用
    }
  }, []);

  return [view, update];
}
