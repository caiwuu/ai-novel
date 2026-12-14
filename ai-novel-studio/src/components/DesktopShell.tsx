"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  IconLogo,
  IconHome,
  IconBooks,
  IconSparkle,
  IconLayers,
  IconUsers,
  IconGlobe,
  IconHistory,
  IconChartBar,
  IconTrash,
  IconSearch,
} from "./icons";
import { useTodayStatsState } from "@/lib/hooks/useTodayStats";
import { CommandPalette } from "./CommandPalette";
import {
  HelpMenu,
  NotificationMenu,
  SettingsMenu,
  UserMenu,
} from "./TopBar";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ width?: number; height?: number; className?: string }>;
}

const navItems: NavItem[] = [
  { href: "/", label: "工作台", icon: IconHome },
  { href: "/works", label: "我的小说", icon: IconBooks },
  { href: "/inspire", label: "灵感库", icon: IconSparkle },
  { href: "/material", label: "素材库", icon: IconLayers },
  { href: "/people", label: "人物库", icon: IconUsers },
  { href: "/worldview", label: "世界观设定", icon: IconGlobe },
  { href: "/ai-history", label: "AI写作记录", icon: IconHistory },
  { href: "/stats", label: "作品数据", icon: IconChartBar },
  { href: "/trash", label: "回收站", icon: IconTrash },
];

export function DesktopShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex-1 flex min-h-0 bg-bg overflow-hidden">
      <DesktopSidebar />
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <DesktopTopBar />
        <main className="flex-1 min-h-0 overflow-y-auto">
          <div className="px-8 py-6 max-w-[1280px] mx-auto">{children}</div>
        </main>
      </div>
    </div>
  );
}

function DesktopSidebar() {
  const pathname = usePathname();
  return (
    <aside className="w-[220px] bg-panel border-r border-border flex flex-col shrink-0">
      {/* Logo */}
      <Link
        href="/"
        className="h-14 px-5 flex items-center gap-2 border-b border-border-soft"
      >
        <div className="w-8 h-8 rounded-lg bg-brand text-white grid place-items-center">
          <IconLogo width={16} height={16} />
        </div>
        <span className="font-semibold text-[15px] tracking-tight">
          AI小说工坊
        </span>
      </Link>

      {/* 导航 */}
      <nav className="flex-1 px-3 py-3 space-y-0.5">
        {navItems.map((item) => {
          const active =
            item.href === "/"
              ? pathname === "/"
              : pathname === item.href || pathname.startsWith(item.href + "/");
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-2.5 h-9 px-3 rounded-lg text-[13px] transition-colors ${
                active
                  ? "bg-brand-soft text-brand font-medium"
                  : "text-text-soft hover:bg-bg hover:text-text"
              }`}
            >
              <Icon width={15} height={15} />
              <span className="flex-1">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* 今日创作数据卡 */}
      <TodayStatsCard />
    </aside>
  );
}

function TodayStatsCard() {
  // 拿不到数据时渲染「—」而不是 0：一组理直气壮的 0 会被读成"今天白干了"
  const { data, error } = useTodayStatsState();
  const today = data?.today ?? null;
  const hours = today
    ? today.minutes >= 60
      ? `${(today.minutes / 60).toFixed(1)} h`
      : `${today.minutes} 分`
    : "—";

  return (
    <div className="m-3 p-3.5 rounded-xl border border-border bg-gradient-to-br from-brand-50 to-panel">
      <div className="text-[12.5px] font-semibold text-text mb-2.5">
        今日创作数据
      </div>
      <div className="grid grid-cols-2 gap-x-2 gap-y-2 text-[11px]">
        <Stat
          label="写作字数"
          value={today ? today.words.toLocaleString() : "—"}
        />
        <Stat label="创作时长" value={hours} />
        <Stat
          label="AI使用次数"
          value={today ? today.aiCalls.toString() : "—"}
        />
        <Stat
          label="完成章节"
          value={today ? today.chapters.toString() : "—"}
        />
      </div>
      {!today && error && (
        <div className="mt-2 text-[10.5px] text-text-mute leading-snug">
          {error}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-text-mute mb-0.5">{label}</div>
      <div className="text-text font-semibold text-[13px]">{value}</div>
    </div>
  );
}

function DesktopTopBar() {
  const [paletteOpen, setPaletteOpen] = useState(false);

  // 全局 ⌘K / Ctrl+K 唤起命令面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 已被编辑器等更内层的处理器消费掉的按键不再抢
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <header className="h-14 bg-panel border-b border-border flex items-center px-6 gap-4 shrink-0">
      {/* 搜索按钮：点击或 ⌘K 唤起命令面板 */}
      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        className="flex-1 max-w-[520px] flex items-center gap-2 h-9 px-3.5 bg-bg hover:bg-bg/70 rounded-lg text-[13px] text-text-mute transition-colors"
      >
        <IconSearch width={14} height={14} />
        <span className="flex-1 text-left">搜作品 / 章节正文 / 角色 / 设定…</span>
        <span className="text-[11px] px-1.5 py-0.5 bg-panel border border-border rounded text-text-mute">
          ⌘K
        </span>
      </button>

      <div className="flex-1" />

      {/* 与写作页 TopBar 保持一致的四个图标：设置 / 帮助 / 通知 / 用户 */}
      <div className="flex items-center gap-3">
        <SettingsMenu />
        <HelpMenu />
        <NotificationMenu />
        <UserMenu />
      </div>

      {paletteOpen && (
        <CommandPalette onClose={() => setPaletteOpen(false)} />
      )}
    </header>
  );
}
