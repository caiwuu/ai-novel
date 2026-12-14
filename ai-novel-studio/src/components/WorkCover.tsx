import {
  IconCoverMountain,
  IconCoverVolcano,
  IconCoverPagoda,
  IconCoverField,
  IconCoverWave,
  IconCoverFrame,
  IconCoverSword,
  IconCoverDraft,
} from "./icons";
import type { CoverIcon } from "@/data/mock";

interface Props {
  color: string;
  icon: CoverIcon;
  size: "sm" | "lg";
  className?: string;
}

const iconMap = {
  mountain: IconCoverMountain,
  volcano: IconCoverVolcano,
  pagoda: IconCoverPagoda,
  field: IconCoverField,
  wave: IconCoverWave,
  frame: IconCoverFrame,
  sword: IconCoverSword,
  draft: IconCoverDraft,
} as const;

/**
 * 封面缩略：
 * - lg：卡片顶部"画感"封面（深色基调 + 多层渐变 + 高光 + 大图标）
 * - sm：表格行内 28x28 迷你封面（同款配色，但简化层数）
 */
export function WorkCover({ color, icon, size, className = "" }: Props) {
  const Icon = iconMap[icon];
  const accent = shiftHue(color, 32);

  if (size === "sm") {
    return (
      <div
        className={`relative w-7 h-7 rounded-md grid place-items-center shrink-0 overflow-hidden ${className}`}
        style={{
          background: `linear-gradient(140deg, ${hex(color, 0.95)} 0%, ${hex(
            accent,
            0.85,
          )} 100%)`,
        }}
      >
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(120% 100% at 0% 0%, rgba(255,255,255,0.45), transparent 60%)",
          }}
        />
        <Icon
          width={14}
          height={14}
          className="relative"
          style={{ color: "rgba(255,255,255,0.95)" }}
        />
      </div>
    );
  }

  return (
    <div
      className={`relative grid place-items-center overflow-hidden ${className}`}
      style={{
        background: `linear-gradient(155deg, ${hex(darken(color, 0.35), 1)} 0%, ${hex(
          color,
          1,
        )} 55%, ${hex(accent, 1)} 100%)`,
      }}
    >
      {/* 远景：模糊光斑（星辉/夕阳/月光） */}
      <div
        className="absolute -top-6 -right-8 w-32 h-32 rounded-full blur-2xl opacity-70"
        style={{ background: hex(lighten(accent, 0.35), 0.55) }}
      />
      <div
        className="absolute -bottom-10 -left-10 w-40 h-28 rounded-full blur-2xl opacity-60"
        style={{ background: hex(darken(color, 0.6), 0.7) }}
      />
      {/* 顶部高光 + 底部暗角，营造"画"的层次 */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(140% 90% at 20% 0%, rgba(255,255,255,0.35), transparent 55%), linear-gradient(180deg, transparent 55%, rgba(0,0,0,0.35))",
        }}
      />
      {/* 主体图标：放大、描边带阴影，营造剪影感 */}
      <Icon
        width={84}
        height={84}
        className="relative drop-shadow-[0_4px_14px_rgba(0,0,0,0.35)]"
        style={{ color: "rgba(255,255,255,0.92)", strokeWidth: 1.2 }}
      />
      {/* 微噪点（用渐变近似），让画面不发"塑料"光 */}
      <div
        className="absolute inset-0 mix-blend-overlay opacity-[0.18]"
        style={{
          backgroundImage:
            "repeating-linear-gradient(45deg, rgba(255,255,255,.6) 0 1px, transparent 1px 3px)",
        }}
      />
    </div>
  );
}

/* ----------------------------- 颜色工具 ----------------------------- */

function parse(hexStr: string): [number, number, number] {
  const m = hexStr.replace("#", "");
  return [
    parseInt(m.slice(0, 2), 16),
    parseInt(m.slice(2, 4), 16),
    parseInt(m.slice(4, 6), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const c = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** 加 alpha，输出 rgba */
function hex(hexStr: string, alpha: number): string {
  const [r, g, b] = parse(hexStr);
  return `rgba(${r},${g},${b},${alpha})`;
}

function darken(hexStr: string, amount: number): string {
  const [r, g, b] = parse(hexStr);
  return toHex(r * (1 - amount), g * (1 - amount), b * (1 - amount));
}

function lighten(hexStr: string, amount: number): string {
  const [r, g, b] = parse(hexStr);
  return toHex(
    r + (255 - r) * amount,
    g + (255 - g) * amount,
    b + (255 - b) * amount,
  );
}

/** 简易"色相偏移"：通过通道置换近似，避免引入完整 HSL 转换 */
function shiftHue(hexStr: string, _deg: number): string {
  const [r, g, b] = parse(hexStr);
  // 通道循环 + 轻微提亮，得到一个"协同色"
  return toHex(g * 0.85 + 30, b * 0.85 + 30, r * 0.85 + 30);
}
