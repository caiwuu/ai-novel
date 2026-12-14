"use client";

import { useEffect, useRef } from "react";

export interface UnsavedGuardOptions {
  /** 是否还有没落库的编辑（含在途请求）。每次事件触发时实时求值，不要传快照 */
  hasUnsaved: () => boolean;
  /**
   * 补发保存。文档销毁会中断普通 fetch，实现方应当用
   * `fetch(..., { keepalive: true })` 发出（body 上限 64KB）。
   */
  onFlush?: () => void;
  enabled?: boolean;
}

/**
 * 关标签页 / 刷新 / 切到后台时的未保存兜底。
 *
 * 页面级卸载与 React 卸载是两回事：路由跳转时组件 cleanup 里补发的请求还能跑完，
 * 而 ⌘W / ⌘R 会连同在途请求一起销毁，只能靠这里拦截。
 */
export function useUnsavedGuard({
  hasUnsaved,
  onFlush,
  enabled = true,
}: UnsavedGuardOptions): void {
  // 监听器只在浏览器事件里回调（必然晚于 commit），所以把最新的回调存进 ref
  // 就能让 addEventListener 只跑一次，而不必随每次 render 重新注册
  const hasUnsavedRef = useRef(hasUnsaved);
  const onFlushRef = useRef(onFlush);
  useEffect(() => {
    hasUnsavedRef.current = hasUnsaved;
    onFlushRef.current = onFlush;
  });

  useEffect(() => {
    if (!enabled) return;

    const flushIfNeeded = () => {
      if (!hasUnsavedRef.current()) return;
      onFlushRef.current?.();
    };

    // 切 tab / 移动端切后台：此时页面还活着，补发是零打扰的兜底
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") flushIfNeeded();
    };

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!hasUnsavedRef.current()) return;
      // 先把请求发出去：用户即便选"仍要离开"，keepalive 请求也已在路上
      onFlushRef.current?.();
      e.preventDefault();
      // 现代浏览器只显示自己的默认文案，自定义字符串无效；
      // 这里赋值只为兼容仍依赖 returnValue 的旧版本
      e.returnValue = true;
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", flushIfNeeded);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", flushIfNeeded);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [enabled]);
}
