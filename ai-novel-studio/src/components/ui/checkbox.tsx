"use client";

import type { MouseEvent } from "react";

interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** brand（默认紫色）或 danger（禁忌等警示项用红色） */
  tone?: "brand" | "danger";
  size?: "sm" | "md";
  className?: string;
  "aria-label"?: string;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
}

/**
 * 自定义复选框，替代浏览器原生 <input type="checkbox">。
 * <button> 属于 labelable 元素，放进 <label> 内点击文字一样能触发切换。
 */
export function Checkbox({
  checked,
  onChange,
  disabled = false,
  tone = "brand",
  size = "md",
  className = "",
  "aria-label": ariaLabel,
  onClick,
}: CheckboxProps) {
  const boxSize = size === "sm" ? "w-3.5 h-3.5 rounded-[3.5px]" : "w-4 h-4 rounded-[4px]";
  const activeStyle =
    tone === "danger"
      ? "bg-danger border-danger text-white"
      : "bg-brand border-brand text-white";
  const idleStyle =
    tone === "danger"
      ? "bg-panel border-border hover:border-danger/60"
      : "bg-panel border-border hover:border-brand/60";

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented && !disabled) {
          onChange(!checked);
        }
      }}
      className={`${boxSize} border inline-flex items-center justify-center shrink-0 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
        checked ? activeStyle : idleStyle
      } ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"} ${className}`}
    >
      {checked && (
        <svg
          viewBox="0 0 12 12"
          fill="none"
          className={size === "sm" ? "w-2.5 h-2.5" : "w-3 h-3"}
          aria-hidden="true"
        >
          <path
            d="M2.5 6.2L5 8.7L9.5 3.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}
