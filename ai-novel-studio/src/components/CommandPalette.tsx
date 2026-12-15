"use client";

import { chapterLabel } from "@/lib/chapter-label";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  IconBooks,
  IconChartBar,
  IconGlobe,
  IconHistory,
  IconHome,
  IconLayers,
  IconPlus,
  IconSearch,
  IconSparkle,
  IconTrash,
  IconUsers,
} from "./icons";
import {
  apiSearch,
  apiWorks,
  type GlobalSearchResponse,
  type WorkSummary,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";

/** 后端 SearchService 每类固定 take 5；命中数达到它就说明结果被截断了 */
const SEARCH_CAP = 5;

/**
 * 命令面板（⌘K）
 *
 * 1) q 为空：作品列表（最近 8 部）+ 跳转命令
 * 2) q 非空：300ms 防抖调 GET /search（M7.5），跨作品搜
 *    作品 / 章节（含正文全文）/ 角色 / 世界设定，外加匹配的跳转命令
 *
 * 桌面壳与写作页顶栏共用同一个实例定义，所以放在独立文件里，
 * 避免 TopBar ↔ DesktopShell 互相 import 形成循环。
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [works, setWorks] = useState<WorkSummary[] | null>(null);
  const [remote, setRemote] = useState<GlobalSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [active, setActive] = useState(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 拉一次作品列表（q 为空时的默认展示，只用前 8 条）
  useEffect(() => {
    let alive = true;
    apiWorks
      .list({ limit: 8 })
      .then((r) => alive && setWorks(r.items))
      .catch(() => alive && setWorks([]));
    return () => {
      alive = false;
    };
  }, []);

  // M7.5：q 非空 → 300ms 防抖全局搜索
  useEffect(() => {
    const kw = q.trim();
    if (!kw) {
      setRemote(null);
      setSearching(false);
      setSearchError(null);
      return;
    }
    setSearching(true);
    setSearchError(null);
    let alive = true;
    const t = setTimeout(() => {
      apiSearch
        .query(kw)
        .then((r) => {
          if (!alive) return;
          setRemote(r);
          setSearching(false);
        })
        .catch((e) => {
          if (!alive) return;
          // 搜索失败与"搜不到"必须区分开，否则用户会误判自己书里没有这个词
          setRemote(null);
          setSearching(false);
          setSearchError(formatApiError(e, { fallback: "搜索失败，请重试" }));
        });
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, retryTick]);

  type CmdItem =
    | {
        kind: "work";
        id: string;
        label: string;
        sub: string;
        coverColor: string;
        run: () => void;
      }
    | {
        kind: "hit";
        group: "chapter" | "character" | "world";
        id: string;
        label: string;
        sub: string;
        run: () => void;
      }
    | {
        kind: "nav";
        label: string;
        sub?: string;
        icon: React.ComponentType<{ width?: number; height?: number }>;
        run: () => void;
      };

  const items = useMemo<CmdItem[]>(() => {
    const kw = q.trim().toLowerCase();
    const list: CmdItem[] = [];

    // 1) 作品命中：q 为空用本地列表；q 非空用后端结果
    if (!kw) {
      for (const w of (works ?? []).slice(0, 8)) {
        list.push({
          kind: "work",
          id: w.id,
          label: w.title,
          sub: `${w.words?.toLocaleString() ?? 0} 字 · ${(w.tags ?? []).join(" · ") || "未分类"}`,
          coverColor: w.coverColor,
          run: () => {
            router.push(`/write?work=${w.id}`);
            onClose();
          },
        });
      }
    } else if (remote) {
      for (const w of remote.works) {
        list.push({
          kind: "work",
          id: w.id,
          label: w.title,
          sub: `${w.words.toLocaleString()} 字 · ${w.tags.join(" · ") || "未分类"}`,
          coverColor: w.coverColor,
          run: () => {
            router.push(`/write?work=${w.id}`);
            onClose();
          },
        });
      }
      // 2) 章节命中（标题或正文）
      for (const c of remote.chapters) {
        list.push({
          kind: "hit",
          group: "chapter",
          id: c.id,
          // 标题自带章号时别拼两遍；每条都带书名——不同书里同名的「序章」否则分不清
          label: chapterLabel(c.number, c.title),
          sub: c.snippet ? `《${c.workTitle}》 ${c.snippet}` : `《${c.workTitle}》`,
          run: () => {
            router.push(`/write?work=${c.workId}&chapter=${c.id}`);
            onClose();
          },
        });
      }
      // 3) 角色命中（?active= 直达命中的那一个，而不是停在列表首项）
      for (const ch of remote.characters) {
        list.push({
          kind: "hit",
          group: "character",
          id: ch.id,
          label: ch.name,
          sub: `《${ch.workTitle}》· ${CHAR_ROLE_LABEL[ch.roleType] ?? ch.roleType}`,
          run: () => {
            router.push(`/characters?work=${ch.workId}&active=${ch.id}`);
            onClose();
          },
        });
      }
      // 4) 世界设定命中
      for (const e of remote.worldEntries) {
        list.push({
          kind: "hit",
          group: "world",
          id: e.id,
          label: e.title,
          sub: `《${e.workTitle}》· ${WORLD_CAT_LABEL[e.category] ?? e.category}`,
          run: () => {
            router.push(`/world?work=${e.workId}`);
            onClose();
          },
        });
      }
    }

    // 5) 跳转命令
    const navs: CmdItem[] = [
      { kind: "nav", label: "新建小说", sub: "创建一部新作品", icon: IconPlus, run: () => { router.push("/works/new"); onClose(); } },
      { kind: "nav", label: "工作台", icon: IconHome, run: () => { router.push("/"); onClose(); } },
      { kind: "nav", label: "我的小说", icon: IconBooks, run: () => { router.push("/works"); onClose(); } },
      { kind: "nav", label: "灵感库", icon: IconSparkle, run: () => { router.push("/inspire"); onClose(); } },
      { kind: "nav", label: "素材库", icon: IconLayers, run: () => { router.push("/material"); onClose(); } },
      { kind: "nav", label: "人物库", icon: IconUsers, run: () => { router.push("/people"); onClose(); } },
      { kind: "nav", label: "世界观设定", icon: IconGlobe, run: () => { router.push("/worldview"); onClose(); } },
      { kind: "nav", label: "AI 写作记录", icon: IconHistory, run: () => { router.push("/ai-history"); onClose(); } },
      { kind: "nav", label: "作品数据", icon: IconChartBar, run: () => { router.push("/stats"); onClose(); } },
      { kind: "nav", label: "回收站", icon: IconTrash, run: () => { router.push("/trash"); onClose(); } },
    ];
    const filteredNavs = kw
      ? navs.filter((n) => n.kind === "nav" && n.label.toLowerCase().includes(kw))
      : navs;
    list.push(...filteredNavs);

    return list;
  }, [q, works, remote, router, onClose]);

  // 重置选中项到第一项
  useEffect(() => {
    setActive(0);
  }, [q, works, remote]);

  // 键盘上下键要把高亮滚进可视区，否则按到第 8 项之后就是盲跳
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-cmd-index="${active}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      items[active]?.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  // 分组：作品 / 章节 / 角色 / 设定 / 跳转（items 顺序即渲染顺序，索引连续）
  const workItems = items.filter((i) => i.kind === "work");
  const chapterHits = items.filter((i) => i.kind === "hit" && i.group === "chapter");
  const charHits = items.filter((i) => i.kind === "hit" && i.group === "character");
  const worldHits = items.filter((i) => i.kind === "hit" && i.group === "world");
  const navItems = items.filter((i) => i.kind === "nav");
  // 各组起始全局索引
  const chapterBase = workItems.length;
  const charBase = chapterBase + chapterHits.length;
  const worldBase = charBase + charHits.length;
  const navBase = worldBase + worldHits.length;

  const isSearch = q.trim().length > 0;
  const hitCount =
    workItems.length + chapterHits.length + charHits.length + worldHits.length;
  // 后端每类只返回前 5 条且不给总数，满 5 条就说明还有没展示出来的命中
  const capped =
    isSearch &&
    [workItems, chapterHits, charHits, worldHits].some(
      (g) => g.length >= SEARCH_CAP,
    );

  return (
    <div className="fixed inset-0 z-50">
      <div
        className="absolute inset-0 bg-black/45 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="absolute left-1/2 top-[14%] -translate-x-1/2 w-[600px] max-w-[92vw] bg-panel rounded-2xl shadow-2xl ring-1 ring-black/5 overflow-hidden flex flex-col max-h-[68vh]">
        {/* 顶部输入：四周留白，避免贴角；内部再裹一层 bg-bg 形成卡片化输入 */}
        <div className="px-3 pt-3 pb-2">
          <div className="flex items-center gap-2.5 px-3.5 h-11 rounded-xl bg-bg border border-border-soft focus-within:border-brand/40 focus-within:bg-panel transition-colors">
            <IconSearch width={16} height={16} className="text-text-mute" />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onKey}
              placeholder="搜作品 / 章节正文 / 角色 / 设定，或输入命令…"
              className="flex-1 bg-transparent outline-none text-[14px] placeholder:text-text-mute"
            />
            <Kbd>esc</Kbd>
          </div>
        </div>

        {/* 列表区 */}
        <div ref={listRef} className="flex-1 overflow-y-auto py-2">
          {searchError && (
            <div className="mx-4 mb-2 px-3 py-2 rounded-lg bg-danger/10 flex items-center gap-2">
              <span className="flex-1 text-[12px] text-danger">
                {searchError}
              </span>
              <button
                onClick={() => setRetryTick((t) => t + 1)}
                className="text-[11.5px] text-danger underline underline-offset-2 shrink-0"
              >
                重试
              </button>
            </div>
          )}

          {items.length === 0 && !searchError && (
            <div className="px-4 py-14 text-center">
              <div className="text-[13px] text-text-soft mb-1">
                {works === null || searching ? "正在搜索…" : "没有匹配项"}
              </div>
              {works !== null && !searching && (
                <div className="text-[11.5px] text-text-mute">
                  可搜作品 / 章节正文 / 角色 / 世界设定，或直接输入命令
                </div>
              )}
            </div>
          )}

          {workItems.length > 0 && (
            <div className="px-2">
              <SectionHeading>
                作品
                {isSearch && workItems.length >= SEARCH_CAP && (
                  <CapHint />
                )}
              </SectionHeading>
              {workItems.map((it, idx) => {
                const i = idx;
                const isActive = active === i;
                if (it.kind !== "work") return null;
                return (
                  <CmdRow
                    key={it.id}
                    index={i}
                    isActive={isActive}
                    onHover={() => setActive(i)}
                    onClick={it.run}
                    leading={
                      <span
                        className="w-9 h-9 rounded-full shrink-0 grid place-items-center text-white text-[12.5px] font-semibold shadow-inner"
                        style={{
                          background: `linear-gradient(135deg, ${it.coverColor} 0%, ${shadeColor(it.coverColor, -20)} 100%)`,
                        }}
                      >
                        {it.label[0]}
                      </span>
                    }
                    title={it.label}
                    sub={it.sub}
                  />
                );
              })}
            </div>
          )}

          {/* M7.5 章节 / 角色 / 设定命中组 */}
          {(
            [
              { heading: "章节", hits: chapterHits, base: chapterBase, badge: "章" },
              { heading: "角色", hits: charHits, base: charBase, badge: "人" },
              { heading: "世界设定", hits: worldHits, base: worldBase, badge: "设" },
            ] as const
          ).map(
            (g) =>
              g.hits.length > 0 && (
                <div key={g.heading} className="px-2 mt-1">
                  <SectionHeading>
                    {g.heading}
                    {g.hits.length >= SEARCH_CAP && <CapHint />}
                  </SectionHeading>
                  {g.hits.map((it, idx) => {
                    const i = g.base + idx;
                    const isActive = active === i;
                    if (it.kind !== "hit") return null;
                    return (
                      <CmdRow
                        key={it.id}
                        index={i}
                        isActive={isActive}
                        onHover={() => setActive(i)}
                        onClick={it.run}
                        leading={
                          <span className="w-9 h-9 rounded-lg grid place-items-center bg-bg text-text-soft text-[11px] shrink-0">
                            {g.badge}
                          </span>
                        }
                        title={it.label}
                        sub={it.sub}
                      />
                    );
                  })}
                </div>
              ),
          )}

          {navItems.length > 0 && (
            <div className="px-2 mt-1">
              <SectionHeading>跳转</SectionHeading>
              {navItems.map((it, idx) => {
                const i = navBase + idx;
                const isActive = active === i;
                if (it.kind !== "nav") return null;
                const Icon = it.icon;
                return (
                  <CmdRow
                    key={it.label}
                    index={i}
                    isActive={isActive}
                    onHover={() => setActive(i)}
                    onClick={it.run}
                    leading={
                      <span className="w-9 h-9 rounded-lg grid place-items-center bg-bg text-text-soft shrink-0">
                        <Icon width={15} height={15} />
                      </span>
                    }
                    title={it.label}
                    sub={it.sub}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* 底部 footer */}
        <div className="px-5 py-2.5 border-t border-border-soft flex items-center gap-4 text-[11px] text-text-mute bg-bg/40">
          <span className="flex items-center gap-1.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            选择
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>↵</Kbd> 打开
          </span>
          <span className="ml-auto">
            {searching
              ? "搜索中…"
              : q.trim()
                ? `${hitCount} 个结果${capped ? "（每类最多 5 条，可缩小关键词）" : ""} · ${navItems.length} 个命令`
                : `${workItems.length} 部作品 · ${navItems.length} 个命令`}
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * 命令面板的单行（作品 / 跳转通用）
 */
function CmdRow({
  index,
  isActive,
  onHover,
  onClick,
  leading,
  title,
  sub,
}: {
  index: number;
  isActive: boolean;
  onHover: () => void;
  onClick: () => void;
  leading: React.ReactNode;
  title: string;
  sub?: string;
}) {
  return (
    <button
      data-cmd-index={index}
      onMouseEnter={onHover}
      onClick={onClick}
      className={`relative w-full px-3 py-2 flex items-center gap-3 text-left rounded-lg transition-colors ${
        isActive ? "bg-brand-soft/70" : "hover:bg-bg"
      }`}
    >
      {isActive && (
        <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-brand" />
      )}
      {leading}
      <div className="flex-1 min-w-0">
        <div
          className={`text-[13.5px] truncate ${
            isActive ? "text-text font-medium" : "text-text"
          }`}
        >
          {title}
        </div>
        {sub && (
          <div className="text-[11.5px] text-text-mute truncate mt-0.5">
            {sub}
          </div>
        )}
      </div>
      {isActive && (
        <span className="text-[10.5px] text-text-mute flex items-center gap-1 shrink-0">
          打开 <Kbd>↵</Kbd>
        </span>
      )}
    </button>
  );
}

const CHAR_ROLE_LABEL: Record<string, string> = {
  hero: "主角",
  heroine: "女主",
  villain: "反派",
  ally: "盟友",
  mystery: "神秘",
  other: "配角",
};

const WORLD_CAT_LABEL: Record<string, string> = {
  power: "力量体系",
  race: "种族",
  geo: "地理",
  rule: "规则",
  history: "历史",
};

function CapHint() {
  return (
    <span className="ml-1.5 normal-case tracking-normal text-text-mute/80">
      最多 {SEARCH_CAP} 条
    </span>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-3 pt-2 pb-1 text-[10.5px] text-text-mute uppercase tracking-[0.08em] font-medium">
      {children}
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded bg-panel border border-border text-[10px] text-text-soft font-sans shadow-sm">
      {children}
    </kbd>
  );
}

/**
 * 把一个 hex 颜色做明度调整：amount 为正变亮、为负变暗
 * 用于作品头像的渐变（同色系深一档，简洁好看）
 */
function shadeColor(hex: string, amount: number): string {
  const m = hex.replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(m)) return hex;
  const num = parseInt(m, 16);
  const clamp = (v: number) => Math.max(0, Math.min(255, v));
  const r = clamp(((num >> 16) & 0xff) + amount);
  const g = clamp(((num >> 8) & 0xff) + amount);
  const b = clamp((num & 0xff) + amount);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
