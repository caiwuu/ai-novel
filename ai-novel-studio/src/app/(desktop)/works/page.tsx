"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  IconSearch,
  IconGrid,
  IconRows,
  IconPlus,
  IconEdit,
  IconClose,
} from "@/components/icons";
import { WorkCardMenu } from "@/components/WorkCardMenu";
import { ManuscriptImport } from "@/components/ManuscriptImport";
import { WorkCover } from "@/components/WorkCover";
import { apiWorks, type WorkSummary } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { useListView } from "@/lib/hooks/useListView";
import { absoluteTime, formatWords, progressPercent, relativeTime } from "@/lib/format";

type Filter = "all" | "writing" | "paused" | "done";

const PAGE_SIZE = 50;

const filters: { id: Filter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "writing", label: "进行中" },
  { id: "paused", label: "已暂停" },
  { id: "done", label: "已完结" },
];

const STATUS_BADGES: Record<
  WorkSummary["status"],
  { label: string; cls: string }
> = {
  writing: { label: "进行中", cls: "bg-brand-soft text-brand" },
  paused: { label: "已暂停", cls: "bg-orange-100 text-orange-600" },
  done: { label: "已完结", cls: "bg-emerald-100 text-emerald-600" },
};

const isFilter = (v: string | null): v is Filter =>
  v === "all" || v === "writing" || v === "paused" || v === "done";

export default function WorksPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [view, setView] = useListView("grid");
  // 筛选进 URL：刷新 / 后退 / 分享链接都能保住当前视图
  const filter: Filter = isFilter(searchParams.get("status"))
    ? (searchParams.get("status") as Filter)
    : "all";
  const keyword = searchParams.get("q") ?? "";

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const [works, setWorks] = useState<WorkSummary[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeq = useRef(0);

  const reload = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setError(null);
    try {
      const page = await apiWorks.list({ limit: PAGE_SIZE });
      if (seq !== reqSeq.current) return;
      setWorks(page.items);
      setNextCursor(page.nextCursor);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setError(formatApiError(e, { fallback: "作品列表加载失败" }));
      setWorks(null);
      setNextCursor(null);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore || loading) return;
    const seq = ++reqSeq.current;
    setLoadingMore(true);
    try {
      const page = await apiWorks.list({
        cursor: nextCursor,
        limit: PAGE_SIZE,
      });
      if (seq !== reqSeq.current) return;
      setWorks((prev) => {
        const seen = new Set((prev ?? []).map((w) => w.id));
        return [...(prev ?? []), ...page.items.filter((w) => !seen.has(w.id))];
      });
      setNextCursor(page.nextCursor);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setError(formatApiError(e, { fallback: "加载更多失败" }));
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, loading]);

  // 后端 /works 没有 q 参数，搜索只作用于已加载的部分——所以计数文案要写清楚
  const list = useMemo(() => {
    if (!works) return [];
    const k = keyword.trim();
    return works.filter((w) => {
      if (filter !== "all" && w.status !== filter) return false;
      if (k && !w.title.includes(k) && !w.tags.some((t) => t.includes(k)))
        return false;
      return true;
    });
  }, [works, filter, keyword]);

  const handleDeleted = (workId: string) =>
    setWorks((rows) => rows?.filter((w) => w.id !== workId) ?? rows);

  const loaded = works?.length ?? 0;

  return (
    <div className="space-y-5">
      <div className="flex items-center">
        <h1 className="text-[20px] font-semibold tracking-tight">我的小说</h1>
        <span className="ml-2 text-[13px] text-text-mute">
          {loading
            ? "加载中…"
            : !works
              ? ""
              : nextCursor
                ? `已加载 ${loaded} 部`
                : `共 ${loaded} 部`}
        </span>
        <ManuscriptImport />
        <Link
          href="/works/new"
          className="ml-2 flex items-center gap-1.5 h-9 px-4 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium shadow-sm transition-colors"
        >
          <IconPlus width={14} height={14} />
          新建小说
        </Link>
      </div>

      <div className="bg-panel rounded-xl shadow-sm px-4 py-3 flex items-center gap-3">
        <div className="flex items-center gap-2 h-9 px-3 bg-bg rounded-lg text-[13px] text-text-mute flex-1 max-w-[360px]">
          <IconSearch width={14} height={14} />
          <input
            value={keyword}
            onChange={(e) => setParams({ q: e.target.value || null })}
            placeholder="搜索小说名 / 标签"
            aria-label="搜索小说"
            className="flex-1 bg-transparent outline-none placeholder:text-text-mute text-text"
          />
          {keyword && (
            <button
              onClick={() => setParams({ q: null })}
              title="清除搜索"
              aria-label="清除搜索"
              className="w-5 h-5 grid place-items-center rounded text-text-mute hover:text-text hover:bg-border/60"
            >
              <IconClose width={10} height={10} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1 bg-bg rounded-lg p-0.5">
          {filters.map((f) => {
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                onClick={() =>
                  setParams({ status: f.id === "all" ? null : f.id })
                }
                className={`px-3 h-7 rounded-md text-[12.5px] transition-colors ${
                  active
                    ? "bg-panel text-brand shadow-sm font-medium"
                    : "text-text-soft hover:text-text"
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex items-center gap-1 bg-bg rounded-md p-0.5">
          <button
            onClick={() => setView("grid")}
            className={`w-7 h-7 grid place-items-center rounded transition-colors ${
              view === "grid"
                ? "bg-panel text-text shadow-sm"
                : "text-text-soft hover:text-text"
            }`}
            title="卡片视图"
            aria-label="卡片视图"
            aria-pressed={view === "grid"}
          >
            <IconGrid width={14} height={14} />
          </button>
          <button
            onClick={() => setView("list")}
            className={`w-7 h-7 grid place-items-center rounded transition-colors ${
              view === "list"
                ? "bg-panel text-text shadow-sm"
                : "text-text-soft hover:text-text"
            }`}
            title="列表视图"
            aria-label="列表视图"
            aria-pressed={view === "list"}
          >
            <IconRows width={14} height={14} />
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-panel rounded-xl shadow-sm py-16 text-center">
          <div className="text-[14px] font-medium text-danger">加载失败</div>
          <div className="text-[12.5px] text-text-mute mt-1">{error}</div>
          <button
            onClick={() => void reload()}
            className="mt-4 px-4 h-8 rounded-md bg-bg hover:bg-border text-[12.5px] text-text-soft"
          >
            重试
          </button>
        </div>
      )}

      {!error &&
        (!works ? (
          <div className="grid grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="bg-panel rounded-xl shadow-sm h-56 animate-pulse"
              />
            ))}
          </div>
        ) : list.length === 0 ? (
          <Empty
            hasWorks={works.length > 0}
            onClear={() => setParams({ q: null, status: null })}
          />
        ) : (
          <>
            {view === "grid" ? (
              <div className="grid grid-cols-4 gap-4">
                {list.map((w) => (
                  <WorkCard key={w.id} work={w} onDeleted={handleDeleted} />
                ))}
              </div>
            ) : (
              // 不能加 overflow-hidden：会把靠底部那几行的「更多操作」下拉整个裁掉
              <div className="bg-panel rounded-xl shadow-sm">
                <WorksTable rows={list} onDeleted={handleDeleted} />
              </div>
            )}
            {nextCursor && (
              <div className="flex flex-col items-center gap-1.5">
                <button
                  onClick={() => void loadMore()}
                  disabled={loadingMore || loading}
                  className="px-4 h-8 rounded-md text-[12.5px] bg-panel border border-border-soft text-text-soft hover:text-text hover:border-border disabled:opacity-50 transition-colors"
                >
                  {loadingMore ? "加载中…" : "加载更多"}
                </button>
                <span className="text-[11px] text-text-mute tabular-nums">
                  已加载 {loaded} 部
                  {keyword.trim() && " · 搜索只作用于已加载的作品"}
                </span>
              </div>
            )}
          </>
        ))}
    </div>
  );
}

function StatusBadge({
  status,
  floating,
}: {
  status: WorkSummary["status"];
  floating?: boolean;
}) {
  const badge = STATUS_BADGES[status];
  return (
    <span
      className={`px-2 py-0.5 rounded-full text-[10px] whitespace-nowrap shrink-0 ${
        floating
          ? "bg-panel/85 backdrop-blur text-text-soft border border-border"
          : badge.cls
      }`}
    >
      {badge.label}
    </span>
  );
}

function WorkCard({
  work,
  onDeleted,
}: {
  work: WorkSummary;
  onDeleted: (workId: string) => void;
}) {
  const percent = progressPercent(work.progress);
  return (
    <Link
      href={`/write?work=${work.id}`}
      className="group bg-panel rounded-xl shadow-sm overflow-hidden hover:shadow-md hover:-translate-y-0.5 transition-all"
    >
      <div className="relative">
        <WorkCover
          color={work.coverColor}
          icon={work.coverIcon}
          size="lg"
          className="h-32"
        />
        <span className="absolute top-2 right-10">
          <StatusBadge status={work.status} floating />
        </span>
        <div className="absolute right-2 top-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <WorkCardMenu
            workId={work.id}
            workTitle={work.title}
            onDeleted={onDeleted}
            variant="dark"
          />
        </div>
      </div>
      <div className="p-3.5">
        <div className="font-semibold text-[13.5px] text-text truncate">
          {work.title}
        </div>
        <div className="text-[11px] text-text-mute mb-2 mt-0.5 truncate">
          {work.tags.length ? work.tags.join(" · ") : "未设置标签"}
        </div>
        <div className="flex items-center gap-2 mb-1.5">
          <div className="flex-1 h-1.5 bg-bg rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-brand to-pink-400 rounded-full"
              style={{ width: `${percent}%` }}
            />
          </div>
          <span className="text-[11px] text-text-soft tabular-nums">
            {percent}%
          </span>
        </div>
        <div className="flex items-center justify-between text-[10.5px] text-text-mute">
          <span>{formatWords(work.words)} 字</span>
          <span title={absoluteTime(work.lastEditAt)}>
            {relativeTime(work.lastEditAt)}
          </span>
        </div>
      </div>
    </Link>
  );
}

function WorksTable({
  rows,
  onDeleted,
}: {
  rows: WorkSummary[];
  onDeleted: (workId: string) => void;
}) {
  return (
    <div className="overflow-x-auto">
    <table className="w-full min-w-[780px] table-fixed text-[12.5px]">
      <thead className="text-[11.5px] text-text-mute">
        <tr>
          <th className="text-left font-medium px-5 py-2.5 w-[32%] whitespace-nowrap">小说名</th>
          <th className="text-left font-medium px-3 py-2.5 w-[18%] whitespace-nowrap">类型</th>
          <th className="text-left font-medium px-3 py-2.5 w-[88px] whitespace-nowrap">字数</th>
          <th className="text-left font-medium px-3 py-2.5 w-[16%] whitespace-nowrap">进度</th>
          <th className="text-left font-medium px-3 py-2.5 w-[100px] whitespace-nowrap">上次编辑</th>
          <th className="text-right font-medium px-5 py-2.5 w-[136px] whitespace-nowrap">操作</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((w) => {
          const percent = progressPercent(w.progress);
          return (
            <tr
              key={w.id}
              className="border-t border-border-soft hover:bg-bg/60 transition-colors"
            >
              <td className="px-5 py-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <WorkCover
                    color={w.coverColor}
                    icon={w.coverIcon}
                    size="sm"
                    className="shrink-0"
                  />
                  <span className="font-medium text-text truncate">
                    {w.title}
                  </span>
                  <StatusBadge status={w.status} />
                </div>
              </td>
              <td className="px-3 py-3 text-text-soft truncate" title={w.tags.join(" · ")}>
                {w.tags.length ? w.tags.join(" · ") : "—"}
              </td>
              <td className="px-3 py-3 text-text-soft whitespace-nowrap tabular-nums">
                {formatWords(w.words)}
              </td>
              <td className="px-3 py-3">
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-1.5 bg-bg rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-brand to-pink-400 rounded-full"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <span className="text-text-soft tabular-nums w-9 text-right">
                    {percent}%
                  </span>
                </div>
              </td>
              <td
                className="px-3 py-3 text-text-soft whitespace-nowrap"
                title={absoluteTime(w.lastEditAt)}
              >
                {relativeTime(w.lastEditAt)}
              </td>
              <td className="px-5 py-3">
                <div className="flex items-center justify-end gap-1.5">
                  <Link
                    href={`/write?work=${w.id}`}
                    className="flex items-center gap-1 px-2.5 h-7 rounded-md text-brand bg-brand-soft hover:bg-brand hover:text-white text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    <IconEdit width={12} height={12} />
                    继续创作
                  </Link>
                  <WorkCardMenu
                    workId={w.id}
                    workTitle={w.title}
                    onDeleted={onDeleted}
                    variant="plain"
                  />
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </div>
  );
}

function Empty({
  hasWorks,
  onClear,
}: {
  hasWorks: boolean;
  onClear: () => void;
}) {
  return (
    <div className="bg-panel rounded-xl shadow-sm py-20 grid place-items-center text-center">
      <div className="w-14 h-14 rounded-full bg-bg grid place-items-center mb-3 text-text-mute">
        <IconSearch width={20} height={20} />
      </div>
      <div className="text-[14px] font-medium text-text">
        {hasWorks ? "没有匹配的小说" : "还没有作品"}
      </div>
      <div className="text-[12.5px] text-text-mute mt-1 mb-4">
        {hasWorks
          ? "换个关键字或筛选条件试试"
          : "从一句话故事开始，AI 帮你把它铺成一本书"}
      </div>
      {hasWorks ? (
        <button
          onClick={onClear}
          className="px-4 h-8 rounded-md text-[12.5px] bg-bg border border-border-soft text-text-soft hover:text-text hover:border-border transition-colors"
        >
          清除全部筛选
        </button>
      ) : (
        <Link
          href="/works/new"
          className="flex items-center gap-1.5 h-9 px-4 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium shadow-sm transition-colors"
        >
          <IconPlus width={14} height={14} />
          新建小说
        </Link>
      )}
    </div>
  );
}
