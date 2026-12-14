/**
 * 字数格式化、相对时间、进度百分比等纯函数。
 */

export function formatWords(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n < 1_000) return `${n}`;
  if (n < 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return `${(n / 10_000).toFixed(1)}万`;
}

/**
 * AI 成本（micro USD，1 USD = 1_000_000）。
 *
 * `null` = 没有成本记录（未知），`0` = 确实没花钱（例如纯 SQL 的一致性子任务），
 * 两者必须区分开——所以前者给 `—`、后者给 `$0`。
 * 金额跨 4 个数量级，按档位选小数位，否则小额一律显示成 `$0.0000`。
 */
export function formatCost(microUsd: number | null | undefined): string {
  if (microUsd == null || !Number.isFinite(microUsd)) return "—";
  if (microUsd === 0) return "$0";
  const usd = microUsd / 1_000_000;
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function progressPercent(p: number): number {
  // 后端返回 0-1；前端展示 0-100，向下取整避免 99.6→100 的视觉偏差。
  if (!Number.isFinite(p) || p <= 0) return 0;
  return Math.min(100, Math.floor(p * 100));
}

export function relativeTime(iso: string, now = new Date()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const diffMs = now.getTime() - t;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  // 未来时间（时钟不同步 / 数据异常）不能说成"刚刚"，那会把异常藏起来
  if (diffMs < -minute) return absoluteTime(iso);
  if (diffMs < minute) return "刚刚";
  if (diffMs < hour) return `${Math.floor(diffMs / minute)}分钟前`;
  if (sameLocalDate(t, now.getTime())) {
    const d = new Date(t);
    return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (sameLocalDate(t + day, now.getTime())) {
    const d = new Date(t);
    return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (diffMs < 30 * day) return `${Math.floor(diffMs / day)} 天前`;
  if (diffMs < 365 * day) return `${Math.floor(diffMs / (30 * day))} 个月前`;
  return `${Math.floor(diffMs / (365 * day))} 年前`;
}

/**
 * 绝对时间，给 `title=` 用。
 * `relativeTime` 是渲染时的快照且不会自动重算，页面挂久了"3 分钟前"会失真，
 * 所有展示相对时间的地方都应该同时挂一个绝对时间的 tooltip。
 */
export function absoluteTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function sameLocalDate(a: number, b: number): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

// ----- 角色 / 世界观 展示用的色板（按 roleType / category 稳定映射） -----

import type { CharacterRoleType, WorldCategory } from "@ai-novel/shared";

export const ROLE_DECOR: Record<
  CharacterRoleType,
  { label: string; gradient: string; tagColor: string }
> = {
  hero: {
    label: "主角",
    gradient: "from-purple-300 to-pink-300",
    tagColor: "bg-brand-soft text-brand",
  },
  heroine: {
    label: "女主",
    gradient: "from-pink-300 to-rose-300",
    tagColor: "bg-pink-100 text-pink-500",
  },
  villain: {
    label: "反派",
    gradient: "from-slate-400 to-slate-600",
    tagColor: "bg-danger/10 text-danger",
  },
  ally: {
    label: "盟友",
    gradient: "from-blue-300 to-cyan-300",
    tagColor: "bg-blue-100 text-blue-500",
  },
  mystery: {
    label: "未知",
    gradient: "from-amber-300 to-orange-400",
    tagColor: "bg-amber-100 text-amber-600",
  },
  other: {
    label: "配角",
    gradient: "from-emerald-300 to-teal-300",
    tagColor: "bg-emerald-100 text-emerald-600",
  },
};

export const WORLD_CATEGORY_META: Record<
  WorldCategory,
  { name: string; color: string }
> = {
  power: { name: "力量体系", color: "bg-brand-soft text-brand" },
  race: { name: "种族 & 家族", color: "bg-blue-100 text-blue-500" },
  geo: { name: "地理 & 势力", color: "bg-green-100 text-green-600" },
  rule: { name: "规则 & 禁忌", color: "bg-orange-100 text-orange-500" },
  history: { name: "历史 & 时间线", color: "bg-pink-100 text-pink-500" },
};

export const WORLD_CATEGORY_ORDER: WorldCategory[] = [
  "power",
  "race",
  "geo",
  "rule",
  "history",
];
