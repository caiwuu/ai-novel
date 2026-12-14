"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * 可自定义的应用级快捷键。
 *
 * 绑定存于 UserSettings.shortcuts（{ actionId: "mod+k" }，只存与默认值不同的项），
 * localStorage 缓存一份让首屏立即生效。各页面用 useShortcut(actionId, handler) 注册，
 * 读的永远是当前绑定，所以设置里改完无需刷新。
 *
 * 组合键写法：小写、"+" 连接，修饰键顺序固定为 mod / alt / shift；
 * mod = macOS 的 ⌘ 或其它平台的 Ctrl（与原先的 metaKey || ctrlKey 判断一致）。
 */

export type ShortcutAction = "palette" | "save" | "focusMode" | "aiContinue";

export const SHORTCUT_ACTIONS: {
  id: ShortcutAction;
  label: string;
  scope: string;
  default: string;
}[] = [
  { id: "palette", label: "唤起命令面板（搜作品 / 正文 / 角色 / 设定）", scope: "全局", default: "mod+k" },
  { id: "save", label: "立即保存当前章节", scope: "写作页", default: "mod+s" },
  { id: "focusMode", label: "切换专注模式", scope: "写作页", default: "mod+." },
  { id: "aiContinue", label: "AI 续写一段（从光标处）", scope: "写作页", default: "mod+j" },
];

/** 编辑器内置、不可改的组合（录制时与它们冲突直接拒绝） */
export const FIXED_SHORTCUTS: { combo: string; label: string }[] = [
  { combo: "mod+b", label: "加粗" },
  { combo: "mod+i", label: "斜体" },
  { combo: "mod+u", label: "下划线" },
  { combo: "mod+z", label: "撤销" },
  { combo: "mod+shift+z", label: "重做" },
  { combo: "mod+a", label: "全选" },
  { combo: "mod+c", label: "复制" },
  { combo: "mod+v", label: "粘贴" },
  { combo: "mod+x", label: "剪切" },
];

/** 浏览器 / 系统抢先处理、页面拦不住或不该拦的组合 */
const RESERVED = new Set(["mod+w", "mod+t", "mod+n", "mod+q", "mod+r", "mod+shift+t", "mod+shift+n", "mod+l", "mod+tab"]);

const LS_KEY = "ai-novel:shortcuts";

// ---------------------------------------------------------------------------
// store
// ---------------------------------------------------------------------------

let overrides: Partial<Record<ShortcutAction, string>> = readCache();
const listeners = new Set<() => void>();

function readCache(): Partial<Record<ShortcutAction, string>> {
  if (typeof window === "undefined") return {};
  try {
    return sanitize(JSON.parse(window.localStorage.getItem(LS_KEY) ?? "{}"));
  } catch {
    return {};
  }
}

function sanitize(raw: unknown): Partial<Record<ShortcutAction, string>> {
  const out: Partial<Record<ShortcutAction, string>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const a of SHORTCUT_ACTIONS) {
    const v = (raw as Record<string, unknown>)[a.id];
    if (typeof v === "string" && v && v !== a.default) out[a.id] = normalizeCombo(v);
  }
  return out;
}

/** 用服务端设置覆盖本地（登录后 / 设置保存后调用） */
export function setShortcutOverrides(raw: unknown) {
  overrides = sanitize(raw);
  try {
    window.localStorage.setItem(LS_KEY, JSON.stringify(overrides));
  } catch {
    // ignore
  }
  listeners.forEach((l) => l());
}

export function getShortcutOverrides(): Partial<Record<ShortcutAction, string>> {
  return overrides;
}

export function bindingOf(action: ShortcutAction): string {
  return overrides[action] ?? SHORTCUT_ACTIONS.find((a) => a.id === action)!.default;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** 组件里读当前绑定（用于展示），设置变更时自动重渲染 */
export function useShortcutBinding(action: ShortcutAction): string {
  return useSyncExternalStore(
    subscribe,
    () => bindingOf(action),
    () => SHORTCUT_ACTIONS.find((a) => a.id === action)!.default,
  );
}

// ---------------------------------------------------------------------------
// 组合键 ↔ 事件
// ---------------------------------------------------------------------------

export function normalizeCombo(combo: string): string {
  const parts = combo.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  const key = parts.filter((p) => !["mod", "alt", "shift"].includes(p)).pop() ?? "";
  return [
    parts.includes("mod") && "mod",
    parts.includes("alt") && "alt",
    parts.includes("shift") && "shift",
    key,
  ]
    .filter(Boolean)
    .join("+");
}

/** 把按键事件转成组合串；单独按下修饰键时返回 null */
export function comboFromEvent(e: KeyboardEvent): string | null {
  const key = e.key.toLowerCase();
  if (["meta", "control", "alt", "shift", "os"].includes(key)) return null;
  // shift+字母时 e.key 是大写，已统一 toLowerCase；shift+数字/符号用 code 还原基础键，避免「⌘⇧1」录成「⌘!」
  let base = key;
  if (e.shiftKey && /^(Digit\d|Period|Comma|Slash|Semicolon|Quote|BracketLeft|BracketRight|Minus|Equal|Backslash)$/.test(e.code)) {
    const map: Record<string, string> = {
      Period: ".", Comma: ",", Slash: "/", Semicolon: ";", Quote: "'",
      BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Backslash: "\\",
    };
    base = e.code.startsWith("Digit") ? e.code.slice(5) : map[e.code];
  }
  return normalizeCombo(
    [(e.metaKey || e.ctrlKey) && "mod", e.altKey && "alt", e.shiftKey && "shift", base].filter(Boolean).join("+"),
  );
}

export function matches(e: KeyboardEvent, combo: string): boolean {
  return comboFromEvent(e) === combo;
}

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** 展示用：["⌘", "K"] / ["Ctrl", "K"] */
export function comboKeys(combo: string): string[] {
  return combo.split("+").map((p) => {
    if (p === "mod") return IS_MAC ? "⌘" : "Ctrl";
    if (p === "alt") return IS_MAC ? "⌥" : "Alt";
    if (p === "shift") return "⇧";
    if (p === " ") return "Space";
    return p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
  });
}

/** 录制时的合法性检查；返回错误文案或 null */
export function validateCombo(action: ShortcutAction, combo: string): string | null {
  const parts = combo.split("+");
  if (!parts.includes("mod") && !parts.includes("alt")) {
    return "需要包含 ⌘/Ctrl 或 ⌥/Alt，否则打字时会误触";
  }
  if (RESERVED.has(combo)) return "这是浏览器保留的组合，页面拦不住";
  const fixed = FIXED_SHORTCUTS.find((f) => f.combo === combo);
  if (fixed) return `与编辑器的「${fixed.label}」冲突`;
  const other = SHORTCUT_ACTIONS.find((a) => a.id !== action && bindingOf(a.id) === combo);
  if (other) return `已被「${other.label}」占用`;
  return null;
}

// ---------------------------------------------------------------------------
// 注册
// ---------------------------------------------------------------------------

/**
 * 注册一个快捷键处理器。handler 用 ref 保存，调用方不必 useCallback。
 * capture：写作页的「保存」需要先于 TopBar 的全局兜底执行（见 WriteShell 注释）。
 */
export function useShortcut(
  action: ShortcutAction,
  handler: (e: KeyboardEvent) => void,
  opts: { capture?: boolean; enabled?: boolean; respectDefaultPrevented?: boolean } = {},
) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  const { capture = false, enabled = true, respectDefaultPrevented = false } = opts;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (respectDefaultPrevented && e.defaultPrevented) return;
      if (!matches(e, bindingOf(action))) return;
      e.preventDefault();
      ref.current(e);
    };
    window.addEventListener("keydown", onKey, { capture });
    return () => window.removeEventListener("keydown", onKey, { capture });
  }, [action, capture, enabled, respectDefaultPrevented]);
}
