"use client";

import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

/**
 * 轻量自定义 Select。
 *
 * 设计目标：
 * - 视觉风格与项目其它弹层（TopBar 三 menu / Sidebar 等）保持一致：白底卡片 +
 *   border + shadow-lg + rounded-lg + 12px 字号 + ScrollArea（细线滚动条）
 * - 行为符合直觉：点按钮展开/收起、点选后关闭、点外部或 Escape 关闭、当前项有 ✓ 标记
 * - 不依赖 native <select>（在 macOS 下样式无法定制）
 * - 不需要 a11y 完美（不是表单提交关键路径），使用 button + 列表 + onClick 足够
 *
 * 用法：
 *   <Select
 *     value={workId}
 *     onChange={setWorkId}
 *     options={[
 *       { value: 'all', label: '全部作品' },
 *       ...works.map(w => ({ value: w.id, label: w.title })),
 *     ]}
 *   />
 */

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  /** 可选副标签，灰色显示在右侧（如计数）*/
  hint?: string;
  /** 可选前缀图标 / 色块 */
  prefix?: ReactNode;
}

interface SelectProps<V extends string = string> {
  value: V;
  onChange: (value: V) => void;
  options: SelectOption<V>[];
  placeholder?: string;
  /** 触发按钮宽度，默认 auto；常用 w-[120px] / w-full */
  className?: string;
  /** 弹层最大高度，默认 280px */
  menuMaxHeight?: number;
  /** 弹层最小宽度，默认 = trigger 宽度 */
  menuMinWidth?: number;
  size?: "sm" | "md";
  disabled?: boolean;
}

export function Select<V extends string = string>({
  value,
  onChange,
  options,
  placeholder = "请选择",
  className = "",
  menuMaxHeight = 280,
  menuMinWidth,
  size = "md",
  disabled = false,
}: SelectProps<V>) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  // 弹层朝上还是朝下：放在卡片 / 窗口底部的下拉框（如人物关系图的「角色 A / B」）
  // 一律朝下展开会被裁掉，用户看到的就是「点了没反应、选不到」
  const [dropUp, setDropUp] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // 弹出时把弹层宽度对齐到 trigger，并决定朝上还是朝下
  useEffect(() => {
    if (!open) return;
    const el = triggerRef.current;
    const w = el?.offsetWidth ?? 0;
    setMenuStyle({ minWidth: Math.max(menuMinWidth ?? w, 140) });
    if (!el) return;
    const rect = el.getBoundingClientRect();
    // 可见区域的下 / 上边界：窗口，或最近一个会裁剪内容的祖先
    let bottom = window.innerHeight;
    let top = 0;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const ov = getComputedStyle(p).overflowY;
      if (ov === "hidden" || ov === "auto" || ov === "scroll" || ov === "clip") {
        const r = p.getBoundingClientRect();
        bottom = Math.min(bottom, r.bottom);
        top = Math.max(top, r.top);
        break;
      }
    }
    const want = Math.min(menuMaxHeight, options.length * 32 + 8);
    const below = bottom - rect.bottom;
    const above = rect.top - top;
    setDropUp(below < want && above > below);
  }, [open, menuMinWidth, menuMaxHeight, options.length]);

  const current = options.find((o) => o.value === value);
  const triggerHeight = size === "sm" ? "h-7" : "h-8";
  const triggerText = size === "sm" ? "text-[11.5px]" : "text-[12.5px]";

  return (
    <div ref={wrapRef} className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={`w-full ${triggerHeight} pl-3 pr-2 inline-flex items-center gap-1.5 rounded-md bg-bg ${triggerText} text-text-soft border border-border-soft hover:border-border focus:outline-none focus:border-brand transition-colors disabled:opacity-50 disabled:cursor-not-allowed`}
      >
        <span className="flex-1 truncate text-left">
          {current ? (
            <>
              {current.prefix ? (
                <span className="mr-1.5 inline-flex align-middle">
                  {current.prefix}
                </span>
              ) : null}
              {current.label}
            </>
          ) : (
            <span className="text-text-mute">{placeholder}</span>
          )}
        </span>
        <ChevronDown
          className={`w-3 h-3 shrink-0 text-text-mute transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          className={`absolute left-0 ${dropUp ? "bottom-full mb-1" : "top-full mt-1"} z-50 bg-panel border border-border rounded-lg shadow-lg overflow-y-auto py-1`}
          style={{
            ...menuStyle,
            maxHeight: menuMaxHeight,
            maxWidth: 360,
            scrollbarWidth: "thin",
          }}
        >
          {options.length === 0 ? (
            <div className="px-3 py-3 text-[12px] text-text-mute text-center">
              无选项
            </div>
          ) : (
            options.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full h-8 px-3 inline-flex items-center gap-2 text-[12.5px] text-left transition-colors ${
                    active
                      ? "bg-brand-soft/60 text-brand"
                      : "text-text hover:bg-bg"
                  }`}
                >
                  {opt.prefix ? (
                    <span className="shrink-0 inline-flex">{opt.prefix}</span>
                  ) : null}
                  <span className="flex-1 truncate">{opt.label}</span>
                  {opt.hint ? (
                    <span className="text-[11px] text-text-mute shrink-0">
                      {opt.hint}
                    </span>
                  ) : null}
                  {active ? (
                    <CheckIcon className="w-3.5 h-3.5 shrink-0 text-brand" />
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

function ChevronDown({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 12 12"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M3 4.5L6 7.5L9 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 14 14"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M3 7.5L5.5 10L11 4.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
