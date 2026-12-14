"use client";

import { useEffect } from "react";
import { apiSettings } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { setShortcutOverrides } from "@/lib/shortcuts";

/**
 * 登录态就绪后拉一次用户设置，把自定义快捷键灌进 lib/shortcuts 的 store。
 * 首屏先用 localStorage 缓存，这里到达后以服务端为准（换设备 / 别处改过时生效）。
 */
export function ShortcutSettingsLoader() {
  const { user } = useAuth();
  useEffect(() => {
    if (!user) return;
    let alive = true;
    apiSettings
      .get()
      .then((s) => {
        if (alive) setShortcutOverrides(s.shortcuts);
      })
      .catch(() => {
        // 拿不到就沿用缓存 / 默认值
      });
    return () => {
      alive = false;
    };
  }, [user]);
  return null;
}
