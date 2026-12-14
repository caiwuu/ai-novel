"use client";

import { useEffect, useState } from "react";
import { apiDashboard, type DashboardResponse } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";

const REFRESH_MS = 30_000;

let cache: DashboardResponse | null = null;
let cacheError: string | null = null;
let lastLoadedAt = 0;
const subs = new Set<() => void>();

async function load() {
  try {
    cache = await apiDashboard.get();
    cacheError = null;
  } catch (e) {
    // 拿不到数据时保留上一次的值，但要记下失败——首次就失败的话 cache 还是 null，
    // 消费端必须能区分"今天还没动笔"和"接口挂了"，不能一律显示 0
    cacheError = formatApiError(e, { fallback: "今日数据暂时读不到" });
  }
  lastLoadedAt = Date.now();
  subs.forEach((s) => s());
}

if (typeof window !== "undefined") {
  // 全局只跑一个轮询；多个组件订阅同一份缓存
  setInterval(() => {
    // 后台标签页没人在看，轮询只是白烧请求；回到前台时会补一次
    if (document.hidden || subs.size === 0) return;
    void load();
  }, REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || subs.size === 0) return;
    if (Date.now() - lastLoadedAt >= REFRESH_MS) void load();
  });
  // 编辑保存后会派发该事件，触发立即刷新
  window.addEventListener("ai-novel:usage-changed", () => void load());
}

export interface TodayStatsState {
  data: DashboardResponse | null;
  /** 最近一次拉取的失败原因；成功后清空。`data` 为 null 且此项非 null = 确实读不到。 */
  error: string | null;
}

/**
 * 全局共享的"今日 / 工作台"数据，DesktopShell + Dashboard 都用它，
 * 保证保存章节后 sidebar 的"写作字数"能即时跟上。
 */
export function useTodayStatsState(): TodayStatsState {
  const [state, setState] = useState<TodayStatsState>({
    data: cache,
    error: cacheError,
  });

  useEffect(() => {
    const sub = () => setState({ data: cache, error: cacheError });
    subs.add(sub);
    if (!cache) void load();
    else sub();
    return () => {
      subs.delete(sub);
    };
  }, []);

  return state;
}

/** 只关心数据、不关心失败原因时用这个。 */
export function useTodayStats(): DashboardResponse | null {
  return useTodayStatsState().data;
}

/** 手动重拉一次（错误态的「重试」按钮、删除作品后的对账）。 */
export function refreshTodayStats(): Promise<void> {
  return load();
}

export function notifyUsageChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event("ai-novel:usage-changed"));
}
