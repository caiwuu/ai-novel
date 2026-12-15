"use client";

/**
 * 正文排版偏好（每台设备各自记，存 localStorage）。
 *
 * 之前字号 14px、行高 2、段距 0.6em、版心 760px 全部写死在 CSS 里：
 * 习惯宋体 / 大字号 / 首行缩进的作者没法调，长时间码字眼睛累。
 * 这些只影响显示，不写进正文——导出 txt / epub 不受影响。
 */
import { useSyncExternalStore, type CSSProperties } from "react";

export type EditorFont = "sans" | "serif" | "kai";
export type EditorWidth = "narrow" | "medium" | "wide";

export interface EditorPrefs {
  font: EditorFont;
  size: number;
  lineHeight: number;
  /** 段距（em） */
  paraGap: number;
  /** 首行缩进两字 */
  indent: boolean;
  width: EditorWidth;
  /** 打字机模式：当前行始终停在屏幕中上部 */
  typewriter: boolean;
  /** 单章目标字数（状态栏进度条） */
  chapterTarget: number;
}

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  font: "sans",
  size: 15,
  lineHeight: 1.9,
  paraGap: 0.6,
  indent: false,
  width: "medium",
  typewriter: false,
  chapterTarget: 3000,
};

export const FONT_STACKS: Record<EditorFont, { label: string; css: string }> = {
  sans: { label: "黑体", css: `"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif` },
  serif: { label: "宋体", css: `"Songti SC","STSong","Noto Serif SC","Source Han Serif SC","SimSun",serif` },
  kai: { label: "楷体", css: `"Kaiti SC","STKaiti","KaiTi","Noto Serif SC",serif` },
};

export const WIDTHS: Record<EditorWidth, { label: string; px: number }> = {
  narrow: { label: "窄", px: 640 },
  medium: { label: "中", px: 760 },
  wide: { label: "宽", px: 920 },
};

const KEY = "ai-novel:editor-prefs";
const listeners = new Set<() => void>();
let cache: EditorPrefs | null = null;

function read(): EditorPrefs {
  if (cache) return cache;
  if (typeof window === "undefined") return DEFAULT_EDITOR_PREFS;
  try {
    const raw = window.localStorage.getItem(KEY);
    cache = raw ? { ...DEFAULT_EDITOR_PREFS, ...JSON.parse(raw) } : DEFAULT_EDITOR_PREFS;
  } catch {
    cache = DEFAULT_EDITOR_PREFS;
  }
  return cache!;
}

export function setEditorPrefs(patch: Partial<EditorPrefs>) {
  cache = { ...read(), ...patch };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* 隐私模式写不进去：本次会话内仍然生效 */
  }
  listeners.forEach((l) => l());
}

export function useEditorPrefs(): EditorPrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => DEFAULT_EDITOR_PREFS,
  );
}

/** 应用到正文容器上的 CSS 变量 */
export function editorPrefsStyle(p: EditorPrefs): CSSProperties {
  return {
    ["--ed-font" as string]: FONT_STACKS[p.font].css,
    ["--ed-size" as string]: `${p.size}px`,
    ["--ed-lh" as string]: String(p.lineHeight),
    ["--ed-gap" as string]: `${p.paraGap}em`,
    ["--ed-indent" as string]: p.indent ? "2em" : "0",
  };
}
