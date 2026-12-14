import type React from "react";

/**
 * 这次回车是不是中文/日文输入法在上屏候选词。
 * Chrome 在 composition 期间按回车会同时派发 keydown{key:"Enter"}，
 * 不拦的话中文用户每选一次词就误触发一次提交。
 */
export function isComposingEnter(e: React.KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;
}
