"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { apiSettings } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import {
  FIXED_SHORTCUTS,
  SHORTCUT_ACTIONS,
  type ShortcutAction,
  bindingOf,
  comboFromEvent,
  comboKeys,
  getShortcutOverrides,
  setShortcutOverrides,
  validateCombo,
} from "@/lib/shortcuts";

function Kbd({ combo }: { combo: string }) {
  return (
    <span className="flex items-center gap-1">
      {comboKeys(combo).map((k, i) => (
        <kbd
          key={i}
          className="px-1.5 py-0.5 text-[11px] bg-bg border border-border rounded text-text-soft min-w-[20px] text-center"
        >
          {k}
        </kbd>
      ))}
    </span>
  );
}

// 让列表跟着 store 刷新（别的标签页 / 加载器改了绑定也能看到）
let version = 0;
const subs = new Set<() => void>();
function bump() {
  version++;
  subs.forEach((s) => s());
}

/** 设置 → 快捷键：点「修改」后按下新的组合键即可；Esc 取消 */
export function ShortcutSettings() {
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => version,
    () => 0,
  );
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const persist = async (next: Partial<Record<ShortcutAction, string>>) => {
    const prev = getShortcutOverrides();
    setShortcutOverrides(next); // 先本地生效，失败再回滚
    bump();
    setSaving(true);
    try {
      await apiSettings.update({ shortcuts: Object.keys(next).length ? next : null });
      setError(null);
    } catch (e) {
      setShortcutOverrides(prev);
      bump();
      setError(formatApiError(e, { fallback: "保存失败" }));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!recording) return;
    // capture：录制期间不让任何页面级快捷键触发
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecording(null);
        setError(null);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return; // 只按了修饰键，继续等
      const err = validateCombo(recording, combo);
      if (err) {
        setError(`${comboKeys(combo).join(" ")}：${err}`);
        return;
      }
      const def = SHORTCUT_ACTIONS.find((a) => a.id === recording)!.default;
      const next = { ...getShortcutOverrides() };
      if (combo === def) delete next[recording];
      else next[recording] = combo;
      setRecording(null);
      void persist(next);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [recording]);

  const overrides = getShortcutOverrides();

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        {SHORTCUT_ACTIONS.map((a) => {
          const combo = bindingOf(a.id);
          const custom = !!overrides[a.id];
          return (
            <div key={a.id} className="flex items-center gap-3 py-1.5">
              <div className="flex-1 min-w-0">
                <div className="text-[12.5px] text-text">{a.label}</div>
                <div className="text-[11px] text-text-mute">{a.scope}</div>
              </div>
              {recording === a.id ? (
                <span className="text-[12px] text-brand animate-pulse">请按下新的组合键…（Esc 取消）</span>
              ) : (
                <Kbd combo={combo} />
              )}
              <button
                onClick={() => {
                  setError(null);
                  setRecording(recording === a.id ? null : a.id);
                }}
                disabled={saving}
                className="px-2 h-7 rounded-md border border-border-soft text-[11.5px] text-text-soft hover:text-text disabled:opacity-50"
              >
                {recording === a.id ? "取消" : "修改"}
              </button>
              <button
                onClick={() => {
                  const next = { ...overrides };
                  delete next[a.id];
                  void persist(next);
                }}
                disabled={!custom || saving}
                className="px-2 h-7 rounded-md text-[11.5px] text-text-mute hover:text-text disabled:opacity-30"
                title={custom ? "恢复默认" : "当前就是默认值"}
              >
                恢复默认
              </button>
            </div>
          );
        })}
      </div>
      {error && <div className="text-[12px] text-danger">{error}</div>}
      <div className="pt-2 border-t border-border-soft">
        <div className="text-[11px] text-text-mute mb-1">编辑器内置（不可修改）</div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1">
          {FIXED_SHORTCUTS.slice(0, 6).map((f) => (
            <div key={f.combo} className="flex items-center justify-between text-[12px] text-text-soft">
              <span>{f.label}</span>
              <Kbd combo={f.combo} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export { Kbd as ShortcutKbd };
