"use client";

/**
 * 主题（亮 / 暗）上下文。
 *
 * 设计:
 * - localStorage 是"瞬时缓存"（避免 SSR 闪屏）;后端 UserSettings.themeMode 是 SoT
 * - 启动顺序:
 *   1. layout 里的 inline script(见 layout.tsx)在 React hydrate 之前
 *      就把 localStorage 里的 theme 写到 <html data-theme>。
 *   2. ThemeProvider mount 后再异步拉 /settings 校准(若与 localStorage 不一致就更新)
 * - setTheme(t) 三步:写 localStorage + 改 <html data-theme> + PATCH /settings
 */

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { apiSettings } from "./api";

export type ThemeMode = "light" | "dark";

const STORAGE_KEY = "ai-novel:theme";

interface ThemeCtx {
  theme: ThemeMode;
  setTheme: (t: ThemeMode) => Promise<void>;
}

const Ctx = createContext<ThemeCtx | null>(null);

function readLocalTheme(): ThemeMode {
  if (typeof window === "undefined") return "light";
  const v = window.localStorage.getItem(STORAGE_KEY);
  return v === "dark" ? "dark" : "light";
}

function applyTheme(t: ThemeMode) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = t;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  // 首帧必须与 SSR 输出一致。直接用 localStorage 做初值会让读 theme 的组件
  // （如 ThemeToggle 的图标）产生 hydration mismatch —— <html suppressHydrationWarning>
  // 只作用于该元素自身的属性，不覆盖子树。真实主题在 React 接管前已由 layout 的
  // inline script 写进 <html data-theme>，所以这里 hydrate 后再追平不会造成视觉闪烁。
  const [theme, setThemeState] = useState<ThemeMode>("light");

  useEffect(() => {
    const local = readLocalTheme();
    if (local !== "light") {
      setThemeState(local);
      applyTheme(local);
    }
  }, []);

  // 启动后异步与服务端校准:
  // - 单机/已登录:settings.themeMode 是 SoT;若与本地不同就以服务端为准
  // - 未登录(401)或失败:静默忽略,保留 localStorage 值
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const s = await apiSettings.get();
        if (!alive) return;
        const remote = (s.themeMode ?? "light") as ThemeMode;
        // 与 localStorage 比而不是与 state 比：state 首帧固定是 "light"，
        // 拿它比较会把"本地 dark、服务端 light"误判成一致
        if (remote !== readLocalTheme()) {
          setThemeState(remote);
          applyTheme(remote);
          window.localStorage.setItem(STORAGE_KEY, remote);
        }
      } catch {
        // 未登录 / 网络异常 — 用本地缓存即可
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 多标签页：在别处切换主题后，这一页也跟着变，不必刷新
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return;
      const next: ThemeMode = e.newValue === "dark" ? "dark" : "light";
      setThemeState(next);
      applyTheme(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setTheme = useCallback(async (next: ThemeMode) => {
    setThemeState(next);
    applyTheme(next);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, next);
    }
    // 后台异步保存到服务端;失败也不阻塞 UI 切换
    try {
      await apiSettings.update({ themeMode: next });
    } catch {
      // 单机未登录场景:静默忽略
    }
  }, []);

  return <Ctx.Provider value={{ theme, setTheme }}>{children}</Ctx.Provider>;
}

export function useTheme(): ThemeCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useTheme must be used within ThemeProvider");
  return v;
}
