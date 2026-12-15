"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { IconHistory } from "@/components/icons";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import {
  apiAiHistory,
  type AITaskHistoryDetail,
  type AITaskHistoryItem,
  type AITaskHistoryStats,
  type AITaskStatus,
} from "@/lib/api";
import { absoluteTime, formatCost, relativeTime } from "@/lib/format";
import { formatApiError } from "@/lib/format-error";
import { useWorkOptions } from "@/lib/hooks/useWorkOptions";

// ---------------- meta ----------------

const CATEGORIES: Array<{
  id: string;
  label: string;
  desc: string;
  color: string;
}> = [
  { id: "all", label: "全部", desc: "所有任务", color: "text-text-soft" },
  {
    id: "paragraph_gen",
    label: "续写",
    desc: "段落级续写",
    color: "text-brand",
  },
  {
    id: "paragraph_rewrite",
    label: "改写",
    desc: "增强冲突 / 加爽点 / 调节奏 …",
    color: "text-orange-500",
  },
  {
    id: "polish",
    label: "润色",
    desc: "语句 / 画面 / 情绪 / 风格",
    color: "text-blue-500",
  },
  {
    id: "inspire",
    label: "灵感",
    desc: "开头 / 事件 / 反派 / 反转 …",
    color: "text-amber-500",
  },
  {
    id: "chapter_analysis",
    label: "章节分析",
    desc: "summary / digest / 单章体检",
    color: "text-emerald-600",
  },
  {
    id: "work_analysis",
    label: "全文分析",
    desc: "全文体检 / 节奏 / 内核",
    color: "text-rose-500",
  },
  {
    id: "consistency",
    label: "一致性",
    desc: "角色 / 规则 / 伏笔一致性子任务",
    color: "text-slate-500",
  },
  {
    id: "onboarding",
    label: "创建引导",
    desc: "标题 / 大纲 / 角色 / 规则",
    color: "text-purple-500",
  },
  {
    id: "tools",
    label: "创作工具",
    desc: "工作台的灵感 / 大纲 / 设定 / 角色生成器",
    color: "text-teal-600",
  },
];

const STATUS_META: Record<
  AITaskStatus,
  { label: string; color: string; bg: string }
> = {
  pending: { label: "等待", color: "text-text-mute", bg: "bg-bg" },
  running: { label: "进行中", color: "text-brand", bg: "bg-brand-soft" },
  succeeded: {
    label: "成功",
    color: "text-emerald-600",
    bg: "bg-emerald-50",
  },
  failed: { label: "失败", color: "text-danger", bg: "bg-danger/10" },
  cancelled: { label: "已取消", color: "text-text-mute", bg: "bg-bg" },
};

type StatusFilter = "all" | AITaskStatus;

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "succeeded", label: "成功" },
  { id: "failed", label: "失败" },
  { id: "running", label: "进行中" },
  { id: "cancelled", label: "已取消" },
];

function formatTokens(p: number | null, c: number | null): string {
  if (p == null && c == null) return "—";
  return `${(p ?? 0).toLocaleString()} / ${(c ?? 0).toLocaleString()}`;
}

// ---------------- page ----------------

export default function AiHistoryPage() {
  const router = useRouter();

  const [stats, setStats] = useState<AITaskHistoryStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);

  const [items, setItems] = useState<AITaskHistoryItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 分页：cursor-based，维护已访问页的 cursor 列表
  // pageCursors[0] = null（首页），pageCursors[n] = 第 n 页的入口 cursor
  const PAGE_SIZE = 15;
  const [page, setPage] = useState(0);
  const [pageCursors, setPageCursors] = useState<(string | null)[]>([null]);
  const [hasNext, setHasNext] = useState(false);

  // 筛选
  const [category, setCategory] = useState<string>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [workId, setWorkId] = useState<string>("all");
  const [parentOnly, setParentOnly] = useState(false);

  // 作品下拉选项。拉不到时要说出来，否则下拉只剩「全部」而用户不知道为什么筛不了
  const { works, error: worksError } = useWorkOptions();

  const reloadStats = useCallback(async () => {
    try {
      const s = await apiAiHistory.stats();
      setStats(s);
      setStatsError(null);
    } catch (e) {
      setStatsError(formatApiError(e, { fallback: "统计加载失败" }));
    }
  }, []);

  // 请求序号：6 个筛选连点会连发多个请求，先发的慢响应不能覆盖后发的快响应
  // （否则 chip 高亮的是「润色」，列表里躺着的是「全部」）
  const reqSeq = useRef(0);

  // 加载指定页：cursor 来自 pageCursors[targetPage]
  const loadPage = useCallback(
    async (targetPage: number, cursor: string | null, silent = false) => {
      const seq = ++reqSeq.current;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const p = await apiAiHistory.list({
          category: category === "all" ? undefined : category,
          status: status === "all" ? undefined : status,
          workId: workId === "all" ? undefined : workId,
          parentOnly,
          cursor: cursor ?? undefined,
          limit: PAGE_SIZE,
        });
        if (seq !== reqSeq.current) return;
        setItems(p.items);
        setHasNext(!!p.nextCursor);
        // 把"下一页的 cursor"写入 pageCursors[targetPage+1]，方便后续翻页
        if (p.nextCursor) {
          setPageCursors((prev) => {
            const next = [...prev];
            next[targetPage + 1] = p.nextCursor;
            return next;
          });
        }
      } catch (e) {
        if (seq !== reqSeq.current) return;
        setError(formatApiError(e, { fallback: "加载失败" }));
        setItems([]);
        setHasNext(false);
      } finally {
        if (seq === reqSeq.current && !silent) setLoading(false);
      }
    },
    [category, status, workId, parentOnly],
  );

  // 筛选变化 → 重置到第 0 页
  useEffect(() => {
    setPage(0);
    setPageCursors([null]);
    void loadPage(0, null);
  }, [loadPage]);

  useEffect(() => {
    void reloadStats();
  }, [reloadStats]);

  // 未完成的任务不会自己变成"成功"——重跑之后如果不轮询，界面就永远停在 pending
  const hasUnfinished = !!items?.some(
    (i) => i.status === "pending" || i.status === "running",
  );
  useEffect(() => {
    if (!hasUnfinished) return;
    const t = setInterval(() => {
      if (document.hidden) return;
      void loadPage(page, pageCursors[page] ?? null, true);
    }, 6000);
    return () => clearInterval(t);
  }, [hasUnfinished, page, pageCursors, loadPage]);

  const goToPage = useCallback(
    (target: number) => {
      if (target < 0) return;
      if (target > page && !hasNext) return;
      const cursor = pageCursors[target] ?? null;
      setPage(target);
      void loadPage(target, cursor);
    },
    [page, hasNext, pageCursors, loadPage],
  );

  // 详情 / 重跑 / 隐藏
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AITaskHistoryDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailReloadTick, setDetailReloadTick] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!activeId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    let alive = true;
    setDetailLoading(true);
    setDetail(null);
    setDetailError(null);
    apiAiHistory
      .detail(activeId)
      .then((d) => {
        if (alive) setDetail(d);
      })
      // 详情的错误必须留在详情面板里：甩到列表区的话用户看着一个永远转圈的
      // 面板，还能对着它点「再跑一次」
      .catch((e) => {
        if (alive) setDetailError(formatApiError(e, { fallback: "详情加载失败" }));
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [activeId, detailReloadTick]);

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((msg: string) => {
    // 不清上一个 timer 的话，连续两次操作时第二条 toast 会被前一个 timer 提前吞掉
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = setTimeout(() => setToast(null), 2500);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  // 重跑会真实调用 LLM 并计费，先弹确认（带上次成本做预期锚定）
  const [rerunTarget, setRerunTarget] = useState<RerunTarget | null>(null);

  const handleRerun = useCallback(
    async (id: string) => {
      setBusyId(id);
      try {
        const { taskId } = await apiAiHistory.rerun(id);
        showToast(`已重跑，新任务 ${taskId.slice(-8)}`);
        // 重跑后回到第 0 页（新任务在最前），并刷新统计
        setPage(0);
        setPageCursors([null]);
        await loadPage(0, null);
        await reloadStats();
      } catch (e) {
        showToast(formatApiError(e, { fallback: "重跑失败" }));
      } finally {
        setBusyId(null);
        setRerunTarget(null);
      }
    },
    [loadPage, reloadStats, showToast],
  );

  const handleHide = useCallback(
    async (id: string) => {
      setBusyId(id);
      try {
        await apiAiHistory.hide(id);
        setItems((rows) => rows?.filter((r) => r.id !== id) ?? null);
        if (activeId === id) setActiveId(null);
        // 记录本身不会被删；90 天是"隐藏标记"的有效期，到期后这条会重新出现
        showToast("已隐藏（记录未删除，隐藏状态保持 90 天）");
      } catch (e) {
        showToast(formatApiError(e, { fallback: "隐藏失败" }));
      } finally {
        setBusyId(null);
      }
    },
    [activeId, showToast],
  );

  const navigateToTask = useCallback(
    (item: AITaskHistoryItem) => {
      if (!item.workId) return;
      // 用户点的是《作品名》，落到全部作品列表是答非所问
      router.push(
        item.chapterId
          ? `/write?work=${item.workId}&chapter=${item.chapterId}`
          : `/write?work=${item.workId}`,
      );
    },
    [router],
  );

  // ---------------- render ----------------

  // 本月一个任务都没有时后端返 0，但「成功率 0%」的语义是"全部失败"，
  // 与"还没跑过"完全不同
  const successRatePct = useMemo(
    () =>
      stats && stats.monthCount > 0
        ? `${Math.round(stats.monthSuccessRate * 100)}%`
        : "—",
    [stats],
  );

  return (
    <div className="flex flex-col gap-4 min-h-0">
      <header className="flex items-center gap-3">
        <div className="w-10 h-10 grid place-items-center rounded-lg bg-bg text-text-soft">
          <IconHistory width={20} height={20} />
        </div>
        <div className="flex-1">
          <h1 className="text-[18px] font-semibold text-text">AI 写作记录</h1>
          <p className="text-[12.5px] text-text-mute">
            所有 AI 任务的历史 — 续写、润色、灵感、体检。可重跑、查看详情、按类别筛选。
          </p>
        </div>
      </header>

      {/* 顶部 4 数字 */}
      <div className="grid grid-cols-4 gap-3">
        <StatCard label="今日任务" value={stats ? stats.todayCount : "—"} />
        <StatCard
          label="本月任务"
          value={stats ? stats.monthCount : "—"}
        />
        <StatCard
          label="本月成本"
          value={
            stats ? formatCost(stats.monthCostMicroUsd) : "—"
          }
          accent
        />
        <StatCard label="成功率" value={successRatePct} />
      </div>

      {statsError && (
        <div className="px-4 py-2 rounded-lg bg-danger/10 text-[12.5px] text-danger">
          {statsError}
        </div>
      )}

      {/* 筛选栏 */}
      <div className="bg-panel rounded-xl shadow-sm p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span
            className="text-[11.5px] text-text-mute mr-1"
            title="chip 上的数字是本月的任务数；下方列表不限时间，所以两者对不上是正常的"
          >
            类别（数字＝本月）
          </span>
          {CATEGORIES.map((c) => {
            const active = category === c.id;
            const count =
              c.id === "all"
                ? stats?.monthCount
                : stats?.monthByCategory[c.id];
            return (
              <button
                key={c.id}
                onClick={() => setCategory(c.id)}
                title={`${c.desc}（本月 ${count ?? 0} 个）`}
                className={`px-3 h-7 rounded-full text-[12px] flex items-center gap-1.5 transition-colors ${
                  active
                    ? "bg-brand text-white"
                    : "bg-bg text-text-soft hover:bg-border"
                }`}
              >
                <span>{c.label}</span>
                {typeof count === "number" && (
                  <span
                    className={`text-[10.5px] ${
                      active ? "opacity-80" : "text-text-mute"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11.5px] text-text-mute mr-1">状态</span>
          {STATUS_FILTERS.map((s) => {
            const active = status === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setStatus(s.id)}
                className={`px-3 h-7 rounded-full text-[12px] transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? "bg-text text-bg font-medium"
                    : "bg-bg text-text-soft hover:bg-border"
                }`}
              >
                {s.label}
              </button>
            );
          })}

          <span className="text-[11.5px] text-text-mute ml-2 mr-1">作品</span>
          <Select
            value={workId}
            onChange={setWorkId}
            size="sm"
            options={[
              { value: "all", label: "全部" },
              ...works.map((w) => ({ value: w.id, label: w.title })),
            ]}
            className="min-w-[120px]"
          />
          {worksError && (
            <span className="text-[11px] text-danger">
              作品列表没加载出来
            </span>
          )}

          <label className="ml-2 inline-flex items-center gap-1.5 text-[12px] text-text-soft cursor-pointer whitespace-nowrap select-none">
            <Checkbox
              checked={parentOnly}
              onChange={setParentOnly}
              size="sm"
            />
            仅父任务
          </label>

          <span className="ml-auto text-[11px] text-text-mute">
            本页 {items?.length ?? 0} 条 ·{" "}
            {hasNext ? "还有下一页" : "已是最后一页"}
          </span>
        </div>
      </div>

      {/* 列表 */}
      <div className="flex gap-4 min-h-0">
        <div className="flex-1 bg-panel rounded-xl shadow-sm overflow-hidden flex flex-col">
          {error && (
            <div className="px-4 py-2 bg-danger/10 text-[12.5px] text-danger">
              {error}
            </div>
          )}
          {loading && !items ? (
            <div className="px-5 py-12 text-center text-[13px] text-text-mute">
              加载中…
            </div>
          ) : items && items.length === 0 ? (
            <EmptyState />
          ) : items ? (
            <div className="flex-1 flex flex-col min-h-0">
              <ul className="flex-1 overflow-auto divide-y divide-border-soft">
                {items.map((it) => (
                  <TaskRow
                    key={it.id}
                    item={it}
                    active={activeId === it.id}
                    busy={busyId === it.id}
                    onClick={() => setActiveId(it.id)}
                    onRerun={() =>
                      setRerunTarget({
                        id: it.id,
                        title: it.displayTitle,
                        costMicroUsd: it.costMicroUsd,
                      })
                    }
                    onHide={() => handleHide(it.id)}
                    onJump={() => navigateToTask(it)}
                  />
                ))}
              </ul>
              <Pagination
                page={page}
                hasNext={hasNext}
                pageSize={PAGE_SIZE}
                currentCount={items.length}
                disabled={loading}
                onPrev={() => goToPage(page - 1)}
                onNext={() => goToPage(page + 1)}
                onJump={(p) => goToPage(p)}
                maxKnownPage={pageCursors.length - 1}
              />
            </div>
          ) : null}
        </div>

        {activeId && (
          <DetailPanel
            taskId={activeId}
            detail={detail}
            loading={detailLoading}
            error={detailError}
            onRetry={() => setDetailReloadTick((t) => t + 1)}
            onClose={() => setActiveId(null)}
            onRerun={() =>
              detail &&
              setRerunTarget({
                id: detail.id,
                title: detail.displayTitle,
                costMicroUsd: detail.costMicroUsd,
              })
            }
            onHide={() => handleHide(activeId)}
            busy={busyId === activeId}
          />
        )}
      </div>

      {rerunTarget && (
        <RerunConfirmDialog
          target={rerunTarget}
          busy={busyId === rerunTarget.id}
          onCancel={() => setRerunTarget(null)}
          onConfirm={() => handleRerun(rerunTarget.id)}
        />
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-lg bg-text/95 text-white text-[12.5px] shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}

interface RerunTarget {
  id: string;
  title: string;
  costMicroUsd: number | null;
}

/**
 * 重跑确认。同域里删除作品 / 永久删章都有二次确认，而唯一真正花钱的动作原本一点就走，
 * 这里补齐，并把上次成本摆出来做预期锚定。
 */
function RerunConfirmDialog({
  target,
  busy,
  onCancel,
  onConfirm,
}: {
  target: RerunTarget;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="w-[400px] bg-panel rounded-xl shadow-xl p-5">
        <div className="text-[14px] font-semibold text-text">重新运行这个任务？</div>
        <p className="mt-2 text-[12.5px] text-text-soft leading-relaxed">
          「{target.title}」会用同样的输入再调用一次 AI，
          <span className="text-text font-medium">产生新的费用</span>
          ，并占用今日配额。
        </p>
        <p className="mt-1.5 text-[11.5px] text-text-mute">
          {target.costMicroUsd != null && target.costMicroUsd > 0
            ? `上次这个任务花了 ${formatCost(target.costMicroUsd)}，本次费用相近。`
            : "上次没有记录到成本，本次实际费用以模型用量为准。"}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={onCancel}
            disabled={busy}
            className="px-3 h-8 rounded-md bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className="px-3 h-8 rounded-md bg-brand text-white text-[12.5px] hover:opacity-90 disabled:opacity-60"
          >
            {busy ? "提交中…" : "确认重跑"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------- subcomponents ----------------

function StatCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: number | string;
  accent?: boolean;
}) {
  return (
    <div className="bg-panel rounded-xl shadow-sm p-4">
      <div className="text-[11.5px] text-text-mute">{label}</div>
      <div
        className={`mt-1.5 text-[22px] font-semibold tracking-tight ${
          accent ? "text-brand" : "text-text"
        }`}
      >
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="px-5 py-16 text-center">
      <div className="text-[13.5px] text-text-soft mb-1">
        还没有 AI 任务记录
      </div>
      <p className="text-[12px] text-text-mute leading-relaxed max-w-[420px] mx-auto">
        在编辑器里点续写 / 灵感 / 体检按钮，所有 AI 调用都会留痕在这里。
      </p>
    </div>
  );
}

/**
 * 分页器
 *
 * cursor-based 分页没有"总页数"，所以只显示：上一页 / 当前页码（数字气泡）/
 * 下一页 / 当前显示条数。点中间数字气泡可在已加载过的页面间跳转。
 */
function Pagination({
  page,
  hasNext,
  pageSize,
  currentCount,
  disabled,
  maxKnownPage,
  onPrev,
  onNext,
  onJump,
}: {
  page: number;
  hasNext: boolean;
  pageSize: number;
  currentCount: number;
  disabled: boolean;
  maxKnownPage: number;
  onPrev: () => void;
  onNext: () => void;
  onJump: (page: number) => void;
}) {
  // 已知页范围：[0, maxKnownPage]，但若 hasNext=true 则当前页+1 也可去
  const lastClickable = Math.max(maxKnownPage, hasNext ? page + 1 : page);
  // 显示窗口：当前页前后各 2 页（最多 5 个气泡）
  const start = Math.max(0, page - 2);
  const end = Math.min(lastClickable, page + 2);
  const pages: number[] = [];
  for (let i = start; i <= end; i++) pages.push(i);

  return (
    <div className="px-4 h-12 flex items-center gap-2 border-t border-border-soft bg-panel">
      <span className="text-[11.5px] text-text-mute">
        第 {page + 1} 页 · 本页 {currentCount} / {pageSize} 条
      </span>
      <div className="flex-1" />
      <button
        onClick={onPrev}
        disabled={disabled || page === 0}
        className="px-3 h-7 rounded-md text-[11.5px] text-text-soft bg-bg hover:bg-border disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        ‹ 上一页
      </button>
      <div className="inline-flex items-center gap-1">
        {pages.map((p) => {
          const active = p === page;
          return (
            <button
              key={p}
              onClick={() => onJump(p)}
              disabled={disabled}
              className={`min-w-[28px] h-7 px-2 rounded-md text-[11.5px] transition-colors disabled:opacity-50 ${
                active
                  ? "bg-brand text-white"
                  : "bg-bg text-text-soft hover:bg-border"
              }`}
            >
              {p + 1}
            </button>
          );
        })}
      </div>
      <button
        onClick={onNext}
        disabled={disabled || !hasNext}
        className="px-3 h-7 rounded-md text-[11.5px] text-text-soft bg-bg hover:bg-border disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        下一页 ›
      </button>
    </div>
  );
}

function TaskRow({
  item,
  active,
  busy,
  onClick,
  onRerun,
  onHide,
  onJump,
}: {
  item: AITaskHistoryItem;
  active: boolean;
  busy: boolean;
  onClick: () => void;
  onRerun: () => void;
  onHide: () => void;
  onJump: () => void;
}) {
  const sm = STATUS_META[item.status];
  const cat = CATEGORIES.find((c) => c.id === item.category);
  return (
    <li
      role="button"
      tabIndex={0}
      aria-expanded={active}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      className={`px-4 py-3 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset ${
        active ? "bg-brand-soft/40" : "hover:bg-bg"
      }`}
    >
      <div className="flex items-center gap-3">
        <span
          className={`shrink-0 w-2 h-2 rounded-full ${
            item.status === "succeeded"
              ? "bg-emerald-500"
              : item.status === "failed"
              ? "bg-danger"
              : item.status === "running"
              ? "bg-brand"
              : item.status === "cancelled"
              ? "bg-text-mute"
              : "bg-text-mute/60"
          }`}
        />
        <span
          className={`shrink-0 px-2 h-5 inline-flex items-center rounded text-[10.5px] font-medium ${sm.bg} ${sm.color}`}
        >
          {sm.label}
        </span>
        {cat && (
          <span
            className={`shrink-0 px-2 h-5 inline-flex items-center rounded text-[10.5px] ${cat.color} bg-bg`}
          >
            {cat.label}
          </span>
        )}
        {item.isParent && (
          <span className="shrink-0 px-2 h-5 inline-flex items-center rounded text-[10.5px] bg-purple-50 text-purple-500">
            父 ·{item.childrenCount}
          </span>
        )}

        <div className="flex-1 min-w-0">
          <div className="text-[13px] text-text font-medium truncate">
            {item.displayTitle}
          </div>
          <div className="text-[11px] text-text-mute mt-0.5 truncate">
            {item.workTitle && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onJump();
                }}
                className="hover:text-brand"
              >
                《{item.workTitle}》
              </button>
            )}
            {item.workTitle && " · "}
            {/* 相对时间是渲染时的快照，挂 title 给出准确时刻 */}
            <span title={absoluteTime(item.createdAt)}>
              {relativeTime(item.createdAt)}
            </span>
            {item.modelUsed && ` · ${item.modelUsed}`}
            {item.costMicroUsd != null && item.costMicroUsd > 0 &&
              ` · ${formatCost(item.costMicroUsd)}`}
            {item.errorCode && (
              <span className="text-danger ml-1">· {item.errorCode}</span>
            )}
          </div>
        </div>

        <div className="shrink-0 flex items-center gap-1">
          {!item.isParent && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onRerun();
              }}
              disabled={busy}
              className="px-2.5 h-7 rounded-md bg-bg hover:bg-border text-[11.5px] text-text-soft disabled:opacity-60"
            >
              {busy ? "…" : "重跑"}
            </button>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onHide();
            }}
            disabled={busy}
            className="px-2.5 h-7 rounded-md text-[11.5px] text-text-mute hover:bg-bg disabled:opacity-60"
          >
            隐藏
          </button>
        </div>
      </div>
    </li>
  );
}

function DetailPanel({
  taskId,
  detail,
  loading,
  error,
  onRetry,
  onClose,
  onRerun,
  onHide,
  busy,
}: {
  taskId: string;
  detail: AITaskHistoryDetail | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
  onRerun: () => void;
  onHide: () => void;
  busy: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  return (
    <aside className="w-[420px] bg-panel rounded-xl shadow-sm flex flex-col overflow-hidden">
      <header className="px-4 h-12 flex items-center gap-2 border-b border-border-soft">
        <div className="text-[13px] font-medium text-text flex-1 truncate">
          任务详情
          <span className="ml-2 text-[11px] text-text-mute font-normal">
            {taskId.slice(-12)}
          </span>
        </div>
        <button
          onClick={onClose}
          className="h-8 w-8 grid place-items-center rounded-md text-text-mute hover:bg-bg"
          aria-label="关闭"
        >
          ×
        </button>
      </header>
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="px-4 py-10 text-center text-[12.5px] text-text-mute">
            加载中…
          </div>
        ) : error || !detail ? (
          <div className="px-4 py-10 text-center">
            <div className="text-[12.5px] text-danger">
              {error ?? "详情加载失败"}
            </div>
            <button
              onClick={onRetry}
              className="mt-3 px-3 h-8 rounded-md bg-bg hover:bg-border text-[12.5px] text-text-soft"
            >
              重试
            </button>
          </div>
        ) : (
          <div className="p-4 space-y-4 text-[12.5px]">
            <DetailRow label="标题" value={detail.displayTitle} />
            <DetailRow
              label="类别 / 类型"
              value={`${detail.category} / ${detail.type}`}
              mono
            />
            <DetailRow
              label="状态"
              value={
                <span className={STATUS_META[detail.status].color}>
                  {STATUS_META[detail.status].label}（{detail.progress}%）
                </span>
              }
            />
            <DetailRow
              label="作品 / 章节"
              value={
                <span className="text-text-soft">
                  {detail.workTitle ?? "—"}
                  {detail.chapterTitle &&
                    ` · 第 ${detail.chapterNumber} 章 ${detail.chapterTitle}`}
                </span>
              }
            />
            <DetailRow label="模型" value={detail.modelUsed ?? "—"} mono />
            <DetailRow
              label="Tokens (in/out)"
              value={formatTokens(detail.promptTokens, detail.completionTokens)}
              mono
            />
            <DetailRow
              label="成本"
              value={formatCost(detail.costMicroUsd)}
              mono
            />
            <DetailRow
              label="创建 → 完成"
              value={
                <span
                  className="text-text-soft"
                  title={`${absoluteTime(detail.createdAt)}${
                    detail.finishedAt
                      ? ` → ${absoluteTime(detail.finishedAt)}`
                      : ""
                  }`}
                >
                  {relativeTime(detail.createdAt)}
                  {detail.finishedAt && ` → ${relativeTime(detail.finishedAt)}`}
                </span>
              }
            />
            {detail.errorCode && (
              <DetailRow
                label="错误"
                value={
                  <div className="text-danger">
                    <div className="font-mono">{detail.errorCode}</div>
                    {detail.errorMessage && (
                      <div className="mt-1 text-[12px]">
                        {detail.errorMessage}
                      </div>
                    )}
                  </div>
                }
              />
            )}

            <DetailJsonBlock title="Input" value={detail.input} />
            <DetailJsonBlock title="Output" value={detail.output} />
            {detail.error != null && (
              <DetailJsonBlock title="Error" value={detail.error} />
            )}
          </div>
        )}
      </div>
      <footer className="px-4 h-12 border-t border-border-soft flex items-center gap-2">
        {/* detail 没到手就不能重跑：既不知道它是不是父任务，也没法给出费用预期 */}
        {detail && !detail.isParent && (
          <button
            onClick={onRerun}
            disabled={busy}
            className="px-3 h-8 rounded-md bg-brand text-white text-[12.5px] hover:opacity-90 disabled:opacity-60"
          >
            {busy ? "…" : "再跑一次"}
          </button>
        )}
        <button
          onClick={onHide}
          disabled={busy}
          className="px-3 h-8 rounded-md bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
        >
          从列表隐藏
        </button>
      </footer>
    </aside>
  );
}

function DetailRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div>
      <div className="text-[11px] text-text-mute mb-1">{label}</div>
      <div className={`text-text ${mono ? "font-mono text-[12px]" : ""}`}>
        {value}
      </div>
    </div>
  );
}

function DetailJsonBlock({ title, value }: { title: string; value: unknown }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  if (value == null) return null;
  let pretty = "";
  try {
    pretty = JSON.stringify(value, null, 2);
  } catch {
    pretty = String(value);
  }
  return (
    <div>
      <div className="flex items-center mb-1">
        <div className="text-[11px] text-text-mute flex-1">{title}</div>
        {/* 来看详情的主要动机之一就是把 output 拿走 */}
        <button
          onClick={() => {
            void navigator.clipboard
              .writeText(pretty)
              .then(() => setCopied(true))
              .catch(() => undefined);
          }}
          className="px-1.5 h-5 rounded text-[10.5px] text-text-mute hover:text-text hover:bg-bg"
          title={`复制 ${title}`}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="bg-bg rounded-lg p-3 text-[11.5px] text-text-soft font-mono overflow-x-auto whitespace-pre-wrap break-words max-h-[260px] overflow-y-auto">
        {pretty}
      </pre>
    </div>
  );
}
