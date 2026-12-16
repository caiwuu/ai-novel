"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { formatCost, formatWords, relativeTime } from "@/lib/format";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import {
  taskLabel,
  WORK_STATUS_LABELS,
  type AiTasksResp,
  type OpsFetcher,
  type OpsTab,
  type OverviewData,
  type QueueStat,
  type RuntimeInfo,
  type SiteSettingsData,
  type SystemHealthResp,
  type UserDetailResp,
  type UsersResp,
  type WorksResp,
} from "./types";

// =============================================================================
// 1. 运营总览（KPI + 7/14/30天交互趋势 + 套餐分布 + AI 功能热度 + 异常速览）
// =============================================================================

export function OverviewPanel({
  data,
  onChangeDays,
  onNavigate,
}: {
  data: OverviewData;
  onChangeDays: (days: 7 | 14 | 30) => void;
  onNavigate: (tab: OpsTab) => void;
}) {
  const { kpis, dailyTrend, aiByType, planDistribution, recentFailures, queues } = data;
  const [metric, setMetric] = useState<
    "aiCalls" | "wordsWritten" | "activeUsers" | "newUsers" | "costMicroUsd"
  >("aiCalls");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const successRate =
    kpis.totalAiTasks > 0
      ? Math.round((kpis.aiSucceeded / kpis.totalAiTasks) * 100)
      : 100;
  const queuePending =
    queues.aiTasks.waiting +
    queues.aiTasks.active +
    queues.exports.waiting +
    queues.exports.active;

  const maxVal = useMemo(
    () => Math.max(1, ...dailyTrend.map((d) => d[metric])),
    [dailyTrend, metric],
  );
  const maxTypeCount = useMemo(
    () => Math.max(1, ...aiByType.map((t) => t.count)),
    [aiByType],
  );

  const hovered = hoverIdx != null ? dailyTrend[hoverIdx] : null;

  return (
    <div className="space-y-5">
      {/* 异常提醒条 */}
      {recentFailures.length > 0 && (
        <div className="bg-danger/5 border border-danger/25 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-2 h-2 rounded-full bg-danger shrink-0" />
            <div className="text-[12.5px] text-text truncate">
              <span className="font-medium text-danger">最近有失败 AI 任务：</span>
              <span className="text-text-soft">
                {taskLabel(recentFailures[0].type)}（{recentFailures[0].userEmail}）—{" "}
                {recentFailures[0].errorMessage}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("ai")}
            className="px-2.5 h-7 rounded-md border border-danger/30 text-[11.5px] text-danger hover:bg-danger/10 whitespace-nowrap shrink-0"
          >
            查看失败日志
          </button>
        </div>
      )}

      {/* 6 张 KPI 卡 */}
      <div className="grid grid-cols-3 gap-4">
        <KpiCard
          label="总注册用户"
          value={kpis.totalUsers.toLocaleString()}
          badge={`今日 +${kpis.newUsersToday}`}
          badgeTone={kpis.newUsersToday > 0 ? "success" : "neutral"}
          sub={`近 7 日新增 +${kpis.newUsers7d}${kpis.suspendedUsers > 0 ? ` · 停用 ${kpis.suspendedUsers}` : ""}`}
        />
        <KpiCard
          label="活跃用户（DAU / WAU）"
          value={`${kpis.dau} / ${kpis.wau}`}
          badge={
            kpis.wau > 0 ? `日活比 ${Math.round((kpis.dau / kpis.wau) * 100)}%` : "暂无活跃"
          }
          badgeTone="brand"
          sub="有实际写作保存或 AI 调用记录的去重用户"
        />
        <KpiCard
          label="全站内容规模"
          value={formatWords(kpis.totalWords)}
          badge={`${kpis.totalWorks} 部作品`}
          badgeTone="neutral"
          sub={`共 ${kpis.totalChapters.toLocaleString()} 个章节 · 均章 ${
            kpis.totalChapters > 0
              ? Math.round(kpis.totalWords / kpis.totalChapters).toLocaleString()
              : 0
          } 字`}
        />
        <KpiCard
          label="AI 调用总量"
          value={kpis.totalAiTasks.toLocaleString()}
          badge={`成功率 ${successRate}%`}
          badgeTone={successRate >= 95 ? "success" : successRate >= 85 ? "warn" : "danger"}
          sub={`今日 ${kpis.todayAiCalls} 次 · 失败 ${kpis.aiFailed} · 运行中 ${kpis.aiRunning}`}
        />
        <KpiCard
          label="AI 估算成本"
          value={formatCost(kpis.totalCostMicroUsd)}
          badge={`今日 ${formatCost(kpis.todayCostMicroUsd)}`}
          badgeTone="brand"
          sub={`输入 ${(kpis.totalTokensIn / 1000).toFixed(1)}k · 输出 ${(kpis.totalTokensOut / 1000).toFixed(1)}k tokens`}
        />
        <KpiCard
          label="后台任务队列"
          value={queuePending === 0 ? "空闲" : `${queuePending} 处理中`}
          badge={queues.aiTasks.ok ? "Redis 正常" : "Redis 异常"}
          badgeTone={queues.aiTasks.ok ? "success" : "danger"}
          sub={`AI 队列待跑 ${queues.aiTasks.waiting} / 失败 ${queues.aiTasks.failed} · 导出队列 ${queues.exports.waiting}`}
        />
      </div>

      {/* 趋势图 + 套餐分布 */}
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-8 bg-panel border border-border rounded-xl p-5">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
            <div>
              <h2 className="text-[14px] font-semibold text-text">
                近 {data.days} 天运营趋势
              </h2>
              <p className="text-[11.5px] text-text-mute mt-0.5">
                {hovered
                  ? `${hovered.day} · 新增 ${hovered.newUsers} · 活跃 ${hovered.activeUsers} · 写作 ${hovered.wordsWritten.toLocaleString()} 字 · AI ${hovered.aiCalls} 次 (${formatCost(hovered.costMicroUsd)})`
                  : "悬停柱状图可查看当日完整 5 项明细"}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-0.5 bg-bg p-0.5 rounded-lg">
                {([7, 14, 30] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => onChangeDays(d)}
                    className={`px-2 h-6 rounded text-[11px] whitespace-nowrap ${
                      data.days === d
                        ? "bg-panel text-brand font-medium shadow-sm"
                        : "text-text-mute hover:text-text"
                    }`}
                  >
                    {d}天
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-0.5 bg-bg p-0.5 rounded-lg">
                {(
                  [
                    { k: "aiCalls", l: "AI调用" },
                    { k: "wordsWritten", l: "字数" },
                    { k: "activeUsers", l: "活跃" },
                    { k: "newUsers", l: "新增" },
                    { k: "costMicroUsd", l: "成本" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.k}
                    type="button"
                    onClick={() => setMetric(m.k)}
                    className={`px-2 h-6 rounded text-[11px] whitespace-nowrap transition-colors ${
                      metric === m.k
                        ? "bg-panel text-brand font-medium shadow-sm"
                        : "text-text-soft hover:text-text"
                    }`}
                  >
                    {m.l}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div
            className="h-[220px] flex items-end gap-1 pt-5"
            onMouseLeave={() => setHoverIdx(null)}
          >
            {dailyTrend.map((d, idx) => {
              const v = d[metric];
              const pct = Math.max(v > 0 ? 6 : 2, Math.round((v / maxVal) * 100));
              const showLabel =
                data.days <= 14 || idx === 0 || idx === dailyTrend.length - 1 || idx % 4 === 0;
              return (
                <div
                  key={d.day}
                  onMouseEnter={() => setHoverIdx(idx)}
                  className="flex-1 flex flex-col items-center gap-1 h-full justify-end min-w-0 cursor-pointer"
                >
                  <span className="text-[9.5px] text-text-mute tabular-nums h-3">
                    {v > 0 && (data.days <= 14 || hoverIdx === idx)
                      ? metric === "costMicroUsd"
                        ? formatCost(v)
                        : v >= 1000
                          ? `${(v / 1000).toFixed(1)}k`
                          : v
                      : ""}
                  </span>
                  <div className="w-full flex-1 flex items-end px-[1px]">
                    <div
                      className={`w-full rounded-t transition-all ${
                        hoverIdx === idx
                          ? "bg-brand"
                          : v > 0
                            ? "bg-brand/75"
                            : "bg-border/50"
                      }`}
                      style={{ height: `${pct}%` }}
                    />
                  </div>
                  <span className="text-[9.5px] text-text-mute tabular-nums h-3.5">
                    {showLabel ? d.day.slice(5) : ""}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* 套餐占比甜甜圈 */}
        <div className="col-span-4 bg-panel border border-border rounded-xl p-5 flex flex-col">
          <h2 className="text-[14px] font-semibold text-text">用户套餐分布</h2>
          <p className="text-[11.5px] text-text-mute mt-0.5 mb-4">
            不含本地默认演示账号
          </p>
          <PlanDonut dist={planDistribution} />
        </div>
      </div>

      {/* AI 功能热度明细表 */}
      <div className="bg-panel border border-border rounded-xl p-5">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-[14px] font-semibold text-text">
              近 {data.days} 天 AI 功能使用热度
            </h2>
            <p className="text-[11.5px] text-text-mute mt-0.5">
              按调用次数排序，含平均耗时、失败数与估算费用
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("ai")}
            className="text-[12px] text-brand hover:underline"
          >
            查看全部流水 →
          </button>
        </div>

        {aiByType.length === 0 ? (
          <div className="py-10 text-center text-[12.5px] text-text-mute">
            近 {data.days} 天暂无 AI 调用记录
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-8 gap-y-3">
            {aiByType.map((t) => (
              <div key={t.type} className="text-[12px]">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-text font-medium truncate">
                    {taskLabel(t.type)}
                    <span className="ml-1.5 text-[10.5px] font-mono text-text-mute">
                      {t.type}
                    </span>
                  </span>
                  <span className="text-text-soft tabular-nums shrink-0 whitespace-nowrap">
                    <b className="text-text">{t.count}</b> 次
                    {t.avgDurationMs != null && ` · ${(t.avgDurationMs / 1000).toFixed(1)}s`}
                    {t.costMicroUsd > 0 && ` · ${formatCost(t.costMicroUsd)}`}
                    {t.failed > 0 && (
                      <span className="ml-1 text-danger">({t.failed}失败)</span>
                    )}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-bg overflow-hidden">
                  <div
                    className="h-full rounded-full bg-brand"
                    style={{ width: `${Math.max(4, (t.count / maxTypeCount) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  badge,
  badgeTone,
  sub,
}: {
  label: string;
  value: string;
  badge: string;
  badgeTone: "brand" | "success" | "warn" | "danger" | "neutral";
  sub: string;
}) {
  const toneCls = {
    brand: "bg-brand-soft text-brand",
    success: "bg-success/10 text-success",
    warn: "bg-warn/15 text-warn",
    danger: "bg-danger/10 text-danger",
    neutral: "bg-bg text-text-soft",
  }[badgeTone];

  return (
    <div className="bg-panel border border-border rounded-xl p-4 flex flex-col justify-between">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] text-text-mute">{label}</span>
        <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium whitespace-nowrap ${toneCls}`}>
          {badge}
        </span>
      </div>
      <div className="mt-2 text-[24px] font-semibold text-text tabular-nums tracking-tight">
        {value}
      </div>
      <div className="mt-1.5 text-[11.5px] text-text-soft truncate" title={sub}>
        {sub}
      </div>
    </div>
  );
}

function PlanDonut({ dist }: { dist: { free: number; pro: number; team: number } }) {
  const total = dist.free + dist.pro + dist.team;
  const items = [
    { key: "free", label: "Free 免费版", count: dist.free, color: "#94a3b8" },
    { key: "pro", label: "Pro 专业版", count: dist.pro, color: "#6c5ce7" },
    { key: "team", label: "Max 旗舰版", count: dist.team, color: "#f59e0b" },
  ];
  const R = 52;
  const C = 68;
  const circ = 2 * Math.PI * R;
  let acc = 0;

  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-4">
      <svg viewBox="0 0 136 136" className="w-[136px] h-[136px]">
        <circle cx={C} cy={C} r={R} fill="none" stroke="var(--color-border)" strokeWidth={18} />
        {total > 0 &&
          items
            .filter((i) => i.count > 0)
            .map((i) => {
              const frac = i.count / total;
              const dash = frac * circ;
              const offset = -acc * circ;
              acc += frac;
              return (
                <circle
                  key={i.key}
                  cx={C}
                  cy={C}
                  r={R}
                  fill="none"
                  stroke={i.color}
                  strokeWidth={18}
                  strokeDasharray={`${dash} ${circ - dash}`}
                  strokeDashoffset={offset}
                  transform={`rotate(-90 ${C} ${C})`}
                />
              );
            })}
        <text
          x={C}
          y={C - 4}
          textAnchor="middle"
          fontSize="18"
          fontWeight="600"
          fill="var(--color-text)"
        >
          {total}
        </text>
        <text
          x={C}
          y={C + 14}
          textAnchor="middle"
          fontSize="10.5"
          fill="var(--color-text-mute)"
        >
          注册用户
        </text>
      </svg>

      <div className="w-full space-y-2 text-[12px]">
        {items.map((i) => (
          <div key={i.key} className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-text-soft">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: i.color }}
              />
              {i.label}
            </span>
            <span className="tabular-nums text-text font-medium">
              {i.count}{" "}
              <span className="text-text-mute font-normal">
                ({total > 0 ? Math.round((i.count / total) * 100) : 0}%)
              </span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// =============================================================================
// 2. 用户管理 + 右侧用户详情抽屉
// =============================================================================

export function UsersPanel({ opsFetch }: { opsFetch: OpsFetcher }) {
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState("all");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("created");
  const [page, setPage] = useState(1);
  const [resp, setResp] = useState<UsersResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [detailUserId, setDetailUserId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set("q", q.trim());
      if (plan !== "all") qs.set("plan", plan);
      if (status !== "all") qs.set("status", status);
      if (sort !== "created") qs.set("sort", sort);
      qs.set("page", String(page));
      const data = await opsFetch<UsersResp>(`/users?${qs.toString()}`);
      setResp(data);
    } catch (e) {
      setErr((e as Error).message || "加载用户列表失败");
    } finally {
      setLoading(false);
    }
  }, [opsFetch, q, plan, status, sort, page]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 180);
    return () => clearTimeout(t);
  }, [load]);

  const patchUser = async (
    id: string,
    body: { plan?: string; isSuspended?: boolean },
  ) => {
    setBusyId(id);
    setErr(null);
    try {
      await opsFetch(`/users/${encodeURIComponent(id)}`, { method: "PATCH", body });
      await load();
    } catch (e) {
      setErr((e as Error).message || "操作失败");
    } finally {
      setBusyId(null);
    }
  };

  const totalPages = resp ? Math.max(1, Math.ceil(resp.total / resp.pageSize)) : 1;

  return (
    <div className="space-y-4">
      {resp && (
        <div className="grid grid-cols-3 gap-4">
          <div className="bg-panel border border-border rounded-xl px-4 py-3 flex items-center justify-between">
            <span className="text-[12px] text-text-mute">注册用户总数</span>
            <span className="text-[18px] font-semibold text-text tabular-nums">
              {resp.summary.all}
            </span>
          </div>
          <div className="bg-panel border border-border rounded-xl px-4 py-3 flex items-center justify-between">
            <span className="text-[12px] text-text-mute">付费套餐（Pro + Max）</span>
            <span className="text-[18px] font-semibold text-brand tabular-nums">
              {resp.summary.paid}
            </span>
          </div>
          <div className="bg-panel border border-border rounded-xl px-4 py-3 flex items-center justify-between">
            <span className="text-[12px] text-text-mute">已停用账号</span>
            <span className="text-[18px] font-semibold text-danger tabular-nums">
              {resp.summary.suspended}
            </span>
          </div>
        </div>
      )}

      <div className="bg-panel border border-border rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border-soft flex items-center gap-2.5 flex-wrap">
          <input
            value={q}
            onChange={(e) => {
              setPage(1);
              setQ(e.target.value);
            }}
            placeholder="搜索邮箱 / 昵称 / 用户ID…"
            className="h-8 w-[240px] px-3 rounded-lg border border-border bg-bg text-[12.5px] outline-none focus:border-brand focus:bg-panel"
          />
          <Select
            value={plan}
            onChange={(v) => {
              setPage(1);
              setPlan(v);
            }}
            size="sm"
            className="w-[106px]"
            options={[
              { value: "all", label: "全部套餐" },
              { value: "free", label: "Free" },
              { value: "pro", label: "Pro" },
              { value: "team", label: "Max" },
            ]}
          />
          <Select
            value={status}
            onChange={(v) => {
              setPage(1);
              setStatus(v);
            }}
            size="sm"
            className="w-[106px]"
            options={[
              { value: "all", label: "全部状态" },
              { value: "active", label: "正常" },
              { value: "suspended", label: "已停用" },
            ]}
          />
          <Select
            value={sort}
            onChange={(v) => {
              setPage(1);
              setSort(v);
            }}
            size="sm"
            className="w-[130px]"
            options={[
              { value: "created", label: "按注册时间" },
              { value: "words", label: "按写作字数" },
              { value: "ai", label: "按 AI 次数" },
              { value: "cost", label: "按 AI 成本" },
              { value: "active", label: "按最近活跃" },
            ]}
          />
          <span className="ml-auto text-[11.5px] text-text-mute tabular-nums">
            点击用户行可查看详情 · 共 {resp?.total ?? 0} 位
          </span>
        </div>

        {err && (
          <div className="px-5 py-2 bg-danger/10 text-[12px] text-danger">{err}</div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-[12.5px]">
            <thead className="bg-bg/50 text-[11.5px] text-text-mute">
              <tr>
                <th className="text-left font-medium px-5 py-2.5 whitespace-nowrap">用户</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">登录方式</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">套餐</th>
                <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">作品 / 章节</th>
                <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">总字数</th>
                <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">AI 次数 / 成本</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">注册时间</th>
                <th className="text-right font-medium px-5 py-2.5 whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading && !resp ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-text-mute">
                    加载中…
                  </td>
                </tr>
              ) : resp && resp.items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-text-mute">
                    没有匹配的用户
                  </td>
                </tr>
              ) : (
                resp?.items.map((u) => (
                  <tr
                    key={u.id}
                    onClick={() => setDetailUserId(u.id)}
                    className={`border-t border-border-soft hover:bg-bg/50 cursor-pointer transition-colors ${
                      u.isSuspended ? "opacity-60" : ""
                    }`}
                  >
                    <td className="px-5 py-3">
                      <div className="font-medium text-text flex items-center gap-1.5">
                        <span>{u.displayName || "未设昵称"}</span>
                        {u.isSuspended && (
                          <span className="px-1.5 py-0.5 rounded bg-danger/10 text-danger text-[10px]">
                            已停用
                          </span>
                        )}
                      </div>
                      <div className="text-[11.5px] text-text-mute">{u.email}</div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-1 flex-wrap">
                        {u.hasPassword && (
                          <span className="px-1.5 py-0.5 rounded bg-bg border border-border-soft text-[10.5px] text-text-soft">
                            密码
                          </span>
                        )}
                        {u.providers.map((p) => (
                          <span
                            key={p}
                            className="px-1.5 py-0.5 rounded bg-brand-soft text-brand text-[10.5px]"
                          >
                            {p === "google" ? "Google" : p === "github" ? "GitHub" : p}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                      <div className="space-y-1">
                        <Select
                          value={u.plan}
                          disabled={busyId === u.id}
                          onChange={(nextPlan) => void patchUser(u.id, { plan: nextPlan })}
                          size="sm"
                          className="w-[88px]"
                          options={[
                            { value: "free", label: "Free" },
                            { value: "pro", label: "Pro" },
                            { value: "team", label: "Max" },
                          ]}
                        />
                        {u.plan !== "free" && (
                          <div className="text-[10.5px] text-text-mute whitespace-nowrap">
                            {u.planExpiresAt
                              ? new Date(u.planExpiresAt).getTime() < Date.now()
                                ? "已过期"
                                : `至 ${u.planExpiresAt.slice(0, 10)}`
                              : "永久"}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-text-soft whitespace-nowrap">
                      {u.worksCount} / {u.chaptersCount}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-text-soft whitespace-nowrap">
                      {formatWords(u.totalWords)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap">
                      <span className="text-text">{u.aiTasksCount}</span>
                      <span className="text-text-mute text-[11px] ml-1.5">
                        {formatCost(u.costMicroUsd)}
                      </span>
                    </td>
                    <td
                      className="px-3 py-3 text-text-mute whitespace-nowrap"
                      title={new Date(u.createdAt).toLocaleString()}
                    >
                      {relativeTime(u.createdAt)}
                    </td>
                    <td
                      className="px-5 py-3 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setDetailUserId(u.id)}
                          className="px-2.5 h-7 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand"
                        >
                          详情
                        </button>
                        {u.id !== "local" && (
                          <button
                            type="button"
                            disabled={busyId === u.id}
                            onClick={() =>
                              void patchUser(u.id, { isSuspended: !u.isSuspended })
                            }
                            className={`px-2.5 h-7 rounded-md border text-[11.5px] disabled:opacity-50 ${
                              u.isSuspended
                                ? "border-success/40 text-success hover:bg-success/10"
                                : "border-border text-text-soft hover:text-danger hover:border-danger"
                            }`}
                          >
                            {u.isSuspended ? "恢复" : "停用"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-border-soft flex items-center justify-end gap-2 text-[12px]">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="px-3 h-7 rounded border border-border text-text-soft disabled:opacity-40"
            >
              上一页
            </button>
            <span className="text-text-mute tabular-nums">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="px-3 h-7 rounded border border-border text-text-soft disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        )}
      </div>

      {detailUserId && (
        <UserDetailDrawer
          userId={detailUserId}
          opsFetch={opsFetch}
          onClose={() => setDetailUserId(null)}
          onUpdated={() => void load()}
        />
      )}
    </div>
  );
}

function UserDetailDrawer({
  userId,
  opsFetch,
  onClose,
  onUpdated,
}: {
  userId: string;
  opsFetch: OpsFetcher;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [detail, setDetail] = useState<UserDetailResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await opsFetch<UserDetailResp>(`/users/${encodeURIComponent(userId)}`);
      setDetail(data);
    } catch (e) {
      setMsg({ tone: "err", text: (e as Error).message || "加载详情失败" });
    } finally {
      setLoading(false);
    }
  }, [opsFetch, userId]);

  useEffect(() => {
    void load();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [load, onClose]);

  const runAction = async (
    label: string,
    fn: () => Promise<unknown>,
  ) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: "ok", text: label });
      await load();
      onUpdated();
    } catch (e) {
      setMsg({ tone: "err", text: (e as Error).message || "操作失败" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[480px] max-w-full h-full bg-panel border-l border-border shadow-2xl flex flex-col">
        <div className="px-5 py-4 border-b border-border flex items-center justify-between shrink-0">
          <div>
            <div className="text-[14.5px] font-semibold text-text">
              {detail?.user.displayName || detail?.user.email || "用户详情"}
            </div>
            <div className="text-[11.5px] text-text-mute font-mono">{userId}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-md hover:bg-bg text-text-mute hover:text-text text-[18px]"
          >
            ×
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {msg && (
            <div
              className={`px-3 py-2 rounded-lg text-[12px] border ${
                msg.tone === "ok"
                  ? "bg-success/10 border-success/30 text-success"
                  : "bg-danger/10 border-danger/30 text-danger"
              }`}
            >
              {msg.text}
            </div>
          )}

          {loading || !detail ? (
            <div className="py-12 text-center text-[13px] text-text-mute">
              加载中…
            </div>
          ) : (
            <>
              {/* 基本信息与运维操作 */}
              <div className="p-4 rounded-xl bg-bg/60 border border-border-soft space-y-3">
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-text-mute">邮箱</span>
                  <span className="text-text font-medium">{detail.user.email}</span>
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-text-mute">当前套餐</span>
                  <Select
                    value={detail.user.plan}
                    disabled={busy}
                    size="sm"
                    className="w-[100px]"
                    onChange={(p) =>
                      void runAction(`已切换为 ${p === "team" ? "MAX" : p.toUpperCase()} 套餐`, () =>
                        opsFetch(`/users/${encodeURIComponent(userId)}`, {
                          method: "PATCH",
                          body: { plan: p },
                        }),
                      )
                    }
                    options={[
                      { value: "free", label: "Free" },
                      { value: "pro", label: "Pro" },
                      { value: "team", label: "Max" },
                    ]}
                  />
                </div>
                {detail.user.plan !== "free" && (
                  <div className="space-y-1.5 text-[12px]">
                    <div className="flex items-center justify-between">
                      <span className="text-text-mute">会员到期时间</span>
                      <span className="text-text font-medium tabular-nums">
                        {detail.user.planExpiresAt
                          ? `${detail.user.planExpiresAt.slice(0, 10)}（${
                              new Date(detail.user.planExpiresAt).getTime() < Date.now()
                                ? "已过期"
                                : `剩 ${Math.ceil((new Date(detail.user.planExpiresAt).getTime() - Date.now()) / 86_400_000)} 天`
                            }）`
                          : "永久有效"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                      {[
                        { label: "+30天", days: 30 },
                        { label: "+90天", days: 90 },
                        { label: "+365天", days: 365 },
                      ].map((opt) => (
                        <button
                          key={opt.days}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const base =
                              detail.user.planExpiresAt &&
                              new Date(detail.user.planExpiresAt).getTime() > Date.now()
                                ? new Date(detail.user.planExpiresAt).getTime()
                                : Date.now();
                            const nextIso = new Date(
                              base + opt.days * 86_400_000,
                            ).toISOString();
                            void runAction(`已延长 ${opt.days} 天会员有效期`, () =>
                              opsFetch(`/users/${encodeURIComponent(userId)}`, {
                                method: "PATCH",
                                body: { planExpiresAt: nextIso },
                              }),
                            );
                          }}
                          className="px-2 h-6 rounded border border-border bg-panel text-[11px] text-text-soft hover:text-brand hover:border-brand disabled:opacity-50"
                        >
                          {opt.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction("已设为永久有效", () =>
                            opsFetch(`/users/${encodeURIComponent(userId)}`, {
                              method: "PATCH",
                              body: { planExpiresAt: null },
                            }),
                          )
                        }
                        className="px-2 h-6 rounded border border-border bg-panel text-[11px] text-text-soft hover:text-success hover:border-success disabled:opacity-50"
                      >
                        设为永久
                      </button>
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-text-mute">活跃设备会话</span>
                  <span className="text-text tabular-nums">{detail.user.activeSessions} 台</span>
                </div>
                <div className="pt-2 border-t border-border-soft flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction("已重置该用户今日 AI 配额", () =>
                        opsFetch(`/users/${encodeURIComponent(userId)}/reset-quota`, {
                          method: "POST",
                        }),
                      )
                    }
                    className="px-2.5 h-7 rounded-md border border-border bg-panel text-[11.5px] text-text-soft hover:text-brand hover:border-brand disabled:opacity-50"
                  >
                    重置今日配额
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction("已强制下线该用户所有设备", () =>
                        opsFetch(`/users/${encodeURIComponent(userId)}/revoke-sessions`, {
                          method: "POST",
                        }),
                      )
                    }
                    className="px-2.5 h-7 rounded-md border border-border bg-panel text-[11.5px] text-text-soft hover:text-warn hover:border-warn disabled:opacity-50"
                  >
                    强制全端下线
                  </button>
                  {detail.user.id !== "local" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          detail.user.isSuspended ? "已恢复账号" : "已停用账号并下线",
                          () =>
                            opsFetch(`/users/${encodeURIComponent(userId)}`, {
                              method: "PATCH",
                              body: { isSuspended: !detail.user.isSuspended },
                            }),
                        )
                      }
                      className={`ml-auto px-2.5 h-7 rounded-md border text-[11.5px] disabled:opacity-50 ${
                        detail.user.isSuspended
                          ? "border-success/40 text-success hover:bg-success/10"
                          : "border-danger/40 text-danger hover:bg-danger/10"
                      }`}
                    >
                      {detail.user.isSuspended ? "恢复账号" : "停用账号"}
                    </button>
                  )}
                </div>
              </div>

              {/* 配额统计 */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl border border-border">
                  <div className="text-[11px] text-text-mute">今日 AI 用量</div>
                  <div className="mt-1 text-[16px] font-semibold text-text tabular-nums">
                    {detail.quota.todayCalls} 次
                  </div>
                  <div className="text-[11px] text-text-soft">
                    {formatCost(detail.quota.todayCostMicroUsd)}
                  </div>
                </div>
                <div className="p-3.5 rounded-xl border border-border">
                  <div className="text-[11px] text-text-mute">本月 AI 用量</div>
                  <div className="mt-1 text-[16px] font-semibold text-text tabular-nums">
                    {detail.quota.monthCalls} 次
                  </div>
                  <div className="text-[11px] text-text-soft">
                    {formatCost(detail.quota.monthCostMicroUsd)}
                  </div>
                </div>
              </div>

              {/* 作品列表 */}
              <div>
                <h3 className="text-[12.5px] font-semibold text-text mb-2">
                  名下作品（{detail.works.length}）
                </h3>
                {detail.works.length === 0 ? (
                  <div className="text-[12px] text-text-mute py-3">暂无作品</div>
                ) : (
                  <div className="space-y-1.5">
                    {detail.works.map((w) => (
                      <div
                        key={w.id}
                        className="px-3 py-2 rounded-lg border border-border-soft bg-bg/40 flex items-center justify-between gap-2 text-[12px]"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-text truncate">{w.title}</div>
                          <div className="text-[11px] text-text-mute">
                            {w.genre || "未分类"} · {w.chaptersCount} 章 · {formatWords(w.totalWords)}
                          </div>
                        </div>
                        <span className="text-[11px] text-text-mute whitespace-nowrap shrink-0">
                          {relativeTime(w.updatedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 最近 AI 记录 */}
              <div>
                <h3 className="text-[12.5px] font-semibold text-text mb-2">
                  近期 AI 调用（最近 15 条）
                </h3>
                {detail.recentTasks.length === 0 ? (
                  <div className="text-[12px] text-text-mute py-3">暂无 AI 记录</div>
                ) : (
                  <div className="space-y-1.5">
                    {detail.recentTasks.map((t) => (
                      <div
                        key={t.id}
                        className="px-3 py-2 rounded-lg border border-border-soft text-[11.5px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-text">
                            {taskLabel(t.type)}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              t.status === "succeeded"
                                ? "bg-success/10 text-success"
                                : t.status === "failed"
                                  ? "bg-danger/10 text-danger"
                                  : "bg-bg text-text-mute"
                            }`}
                          >
                            {t.status}
                          </span>
                        </div>
                        <div className="mt-0.5 text-text-mute flex items-center justify-between">
                          <span>
                            {relativeTime(t.createdAt)}
                            {t.durationMs != null && ` · ${(t.durationMs / 1000).toFixed(1)}s`}
                          </span>
                          <span>{t.costMicroUsd != null ? formatCost(t.costMicroUsd) : "—"}</span>
                        </div>
                        {t.errorMessage && (
                          <div className="mt-1 text-danger break-all">{t.errorMessage}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 3. 全站作品内容概览
// =============================================================================

export function WorksPanel({ opsFetch }: { opsFetch: OpsFetcher }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("updated");
  const [page, setPage] = useState(1);
  const [resp, setResp] = useState<WorksResp | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set("q", q.trim());
      if (sort !== "updated") qs.set("sort", sort);
      qs.set("page", String(page));
      const data = await opsFetch<WorksResp>(`/works?${qs.toString()}`);
      setResp(data);
    } finally {
      setLoading(false);
    }
  }, [opsFetch, q, sort, page]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 180);
    return () => clearTimeout(t);
  }, [load]);

  const totalPages = resp ? Math.max(1, Math.ceil(resp.total / resp.pageSize)) : 1;

  return (
    <div className="bg-panel border border-border rounded-xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-border-soft flex items-center gap-2.5 flex-wrap">
        <input
          value={q}
          onChange={(e) => {
            setPage(1);
            setQ(e.target.value);
          }}
          placeholder="搜索书名 / 题材 / 作者邮箱…"
          className="h-8 w-[260px] px-3 rounded-lg border border-border bg-bg text-[12.5px] outline-none focus:border-brand focus:bg-panel"
        />
        <Select
          value={sort}
          onChange={(v) => {
            setPage(1);
            setSort(v);
          }}
          size="sm"
          className="w-[130px]"
          options={[
            { value: "updated", label: "按最近更新" },
            { value: "words", label: "按总字数" },
            { value: "chapters", label: "按章节数" },
          ]}
        />
        <span className="ml-auto text-[12px] text-text-mute tabular-nums">
          全站共 {resp?.total ?? 0} 部活跃作品
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[920px] text-[12.5px]">
          <thead className="bg-bg/50 text-[11.5px] text-text-mute">
            <tr>
              <th className="text-left font-medium px-5 py-2.5 whitespace-nowrap">作品</th>
              <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">作者</th>
              <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">状态</th>
              <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">卷 / 章</th>
              <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">人物 / 设定</th>
              <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">总字数</th>
              <th className="text-right font-medium px-5 py-2.5 whitespace-nowrap">最近更新</th>
            </tr>
          </thead>
          <tbody>
            {loading && !resp ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-text-mute">
                  加载中…
                </td>
              </tr>
            ) : !resp || resp.items.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-text-mute">
                  暂无匹配作品
                </td>
              </tr>
            ) : (
              resp.items.map((w) => {
                const st = WORK_STATUS_LABELS[w.status] ?? {
                  label: w.status,
                  cls: "bg-bg text-text-soft",
                };
                return (
                  <tr key={w.id} className="border-t border-border-soft hover:bg-bg/40">
                    <td className="px-5 py-3">
                      <div className="font-medium text-text">{w.title}</div>
                      <div className="text-[11px] text-text-mute">
                        {[w.genre, ...w.tags.slice(0, 3)].filter(Boolean).join(" · ") || "未设标签"}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="text-text">{w.userName || "—"}</div>
                      <div className="text-[11px] text-text-mute">{w.userEmail}</div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded-full text-[10.5px] ${st.cls}`}>
                        {st.label}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-text-soft whitespace-nowrap">
                      {w.volumesCount} 卷 / {w.chaptersCount} 章
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-text-soft whitespace-nowrap">
                      {w.charactersCount} 人 / {w.worldEntriesCount} 条
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-medium text-text whitespace-nowrap">
                      {formatWords(w.totalWords)}
                    </td>
                    <td
                      className="px-5 py-3 text-right text-text-mute whitespace-nowrap"
                      title={new Date(w.updatedAt).toLocaleString()}
                    >
                      {relativeTime(w.updatedAt)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="px-5 py-3 border-t border-border-soft flex items-center justify-end gap-2 text-[12px]">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
            className="px-3 h-7 rounded border border-border text-text-soft disabled:opacity-40"
          >
            上一页
          </button>
          <span className="text-text-mute tabular-nums">
            {page} / {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="px-3 h-7 rounded border border-border text-text-soft disabled:opacity-40"
          >
            下一页
          </button>
        </div>
      )}
    </div>
  );
}

// =============================================================================
// 4. AI 监控与可展开任务日志
// =============================================================================

export function AiMonitorPanel({ opsFetch }: { opsFetch: OpsFetcher }) {
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const [data, setData] = useState<AiTasksResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: "60" });
      if (status !== "all") qs.set("status", status);
      if (q.trim()) qs.set("q", q.trim());
      const res = await opsFetch<AiTasksResp>(`/ai-tasks?${qs.toString()}`);
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [opsFetch, status, q]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 180);
    return () => clearTimeout(t);
  }, [load]);

  const statusPill = (s: string) => {
    if (s === "succeeded") return "bg-success/10 text-success";
    if (s === "failed") return "bg-danger/10 text-danger";
    if (s === "running" || s === "pending") return "bg-brand-soft text-brand";
    return "bg-bg text-text-mute";
  };

  return (
    <div className="space-y-4">
      {/* 模型消耗卡片 */}
      {data && data.models.length > 0 && (
        <div className="grid grid-cols-3 gap-4">
          {data.models.slice(0, 6).map((m) => (
            <div
              key={m.model}
              className="bg-panel border border-border rounded-xl p-4"
            >
              <div className="text-[12px] font-mono text-text font-medium truncate">
                {m.model}
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <span className="text-[20px] font-semibold text-text tabular-nums">
                  {m.calls.toLocaleString()} 次
                </span>
                <span className="text-[12.5px] font-medium text-brand tabular-nums">
                  {formatCost(m.costMicroUsd)}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-text-mute tabular-nums">
                输入 {(m.tokensIn / 1000).toFixed(1)}k · 输出{" "}
                {(m.tokensOut / 1000).toFixed(1)}k tokens
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="bg-panel border border-border rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border-soft flex items-center gap-2.5 flex-wrap">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索用户邮箱 / 任务类型 / taskId…"
            className="h-8 w-[240px] px-3 rounded-lg border border-border bg-bg text-[12.5px] outline-none focus:border-brand focus:bg-panel"
          />
          <Select
            value={status}
            onChange={setStatus}
            size="sm"
            className="w-[116px]"
            options={[
              { value: "all", label: "全部状态" },
              { value: "succeeded", label: "成功" },
              { value: "failed", label: "失败" },
              { value: "running", label: "进行中" },
              { value: "cancelled", label: "已取消" },
            ]}
          />
          <button
            type="button"
            onClick={() => void load()}
            className="ml-auto px-3 h-7 rounded-md border border-border text-[12px] text-text-soft hover:text-brand hover:border-brand"
          >
            刷新流水
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-[12px]">
            <thead className="bg-bg/50 text-[11px] text-text-mute">
              <tr>
                <th className="text-left font-medium px-5 py-2.5 whitespace-nowrap">时间</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">用户</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">作品</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">功能类型</th>
                <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">状态</th>
                <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">耗时</th>
                <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">成本</th>
                <th className="text-left font-medium px-5 py-2.5 whitespace-nowrap">模型 / 报错</th>
              </tr>
            </thead>
            <tbody>
              {loading && !data ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-text-mute">
                    加载中…
                  </td>
                </tr>
              ) : !data || data.items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-text-mute">
                    暂无任务记录
                  </td>
                </tr>
              ) : (
                data.items.map((r) => {
                  const isOpen = expandedId === r.id;
                  return (
                    <Fragment key={r.id}>
                      <tr
                        onClick={() => setExpandedId(isOpen ? null : r.id)}
                        className="border-t border-border-soft hover:bg-bg/50 cursor-pointer"
                      >
                        <td
                          className="px-5 py-2.5 text-text-mute whitespace-nowrap"
                          title={new Date(r.createdAt).toLocaleString()}
                        >
                          {relativeTime(r.createdAt)}
                        </td>
                        <td className="px-3 py-2.5 text-text truncate max-w-[160px]">
                          {r.userEmail}
                        </td>
                        <td className="px-3 py-2.5 text-text-soft truncate max-w-[130px]">
                          {r.workTitle ?? "—"}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className="text-text font-medium">{taskLabel(r.type)}</span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10.5px] ${statusPill(r.status)}`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-text-soft whitespace-nowrap">
                          {r.durationMs != null ? `${(r.durationMs / 1000).toFixed(1)}s` : "—"}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-text-soft whitespace-nowrap">
                          {r.costMicroUsd != null ? formatCost(r.costMicroUsd) : "—"}
                        </td>
                        <td
                          className="px-5 py-2.5 truncate max-w-[220px]"
                          title={r.errorMessage ?? r.model ?? ""}
                        >
                          {r.errorMessage ? (
                            <span className="text-danger">{r.errorMessage}</span>
                          ) : (
                            <span className="text-text-mute font-mono text-[11px]">
                              {r.model ?? "—"}
                            </span>
                          )}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr key={`${r.id}-detail`} className="bg-bg/50">
                          <td colSpan={8} className="px-5 py-3 text-[11.5px] space-y-1.5">
                            <div className="flex items-center gap-4 flex-wrap text-text-soft">
                              <span>
                                Task ID: <code className="text-text">{r.id}</code>
                              </span>
                              <span>
                                英文类型: <code className="text-text">{r.type}</code>
                              </span>
                              <span>
                                Tokens:{" "}
                                <b className="text-text">
                                  {r.tokensIn ?? 0} in / {r.tokensOut ?? 0} out
                                </b>
                              </span>
                              <span>
                                时间: {new Date(r.createdAt).toLocaleString()}
                              </span>
                            </div>
                            {r.errorRaw && (
                              <pre className="p-2.5 rounded-lg bg-panel border border-danger/30 text-danger text-[11px] overflow-x-auto">
                                {r.errorRaw}
                              </pre>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 5. 系统健康、队列与 SMTP 测试
// =============================================================================

export function SystemHealthPanel({ opsFetch }: { opsFetch: OpsFetcher }) {
  const [health, setHealth] = useState<SystemHealthResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [testTo, setTestTo] = useState("");
  const [sending, setSending] = useState(false);
  const [mailMsg, setMailMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(
    null,
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await opsFetch<SystemHealthResp>("/system");
      setHealth(data);
    } finally {
      setLoading(false);
    }
  }, [opsFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const sendTestMail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testTo.trim()) return;
    setSending(true);
    setMailMsg(null);
    try {
      await opsFetch("/system/test-email", {
        method: "POST",
        body: { to: testTo.trim() },
      });
      setMailMsg({ tone: "ok", text: `测试邮件已发送到 ${testTo.trim()}` });
    } catch (err) {
      setMailMsg({ tone: "err", text: (err as Error).message || "发送失败" });
    } finally {
      setSending(false);
    }
  };

  if (loading || !health) {
    return (
      <div className="bg-panel border border-border rounded-xl p-12 text-center text-[13px] text-text-mute">
        正在采集系统健康指标…
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* 基础设施状态卡 */}
      <div className="grid grid-cols-4 gap-4">
        <KpiCard
          label="PostgreSQL"
          value={`${health.db.latencyMs} ms`}
          badge={health.db.ok ? "正常" : "异常"}
          badgeTone={health.db.ok ? "success" : "danger"}
          sub={`库体积 ${health.db.sizeMb} MB`}
        />
        <KpiCard
          label="Redis"
          value={`${health.redis.latencyMs} ms`}
          badge={health.redis.ok ? "正常" : "异常"}
          badgeTone={health.redis.ok ? "success" : "danger"}
          sub={`内存占用 ${health.redis.memory}`}
        />
        <KpiCard
          label="API 内存占用"
          value={`${health.runtime.memoryRssMb} MB`}
          badge={health.runtime.nodeVersion}
          badgeTone="neutral"
          sub={`Heap ${health.runtime.memoryHeapUsedMb} / ${health.runtime.memoryHeapTotalMb} MB`}
        />
        <KpiCard
          label="连续运行时长"
          value={`${Math.floor(health.runtime.uptimeSeconds / 60)} 分钟`}
          badge={health.runtime.appMode.toUpperCase()}
          badgeTone="brand"
          sub={health.runtime.llmModel || "未配置模型"}
        />
      </div>

      {/* BullMQ 队列详情 */}
      <div className="grid grid-cols-2 gap-4">
        <QueueCard title="AI 任务队列（ai-tasks）" stat={health.queues.aiTasks} />
        <QueueCard title="导出任务队列（exports）" stat={health.queues.exports} />
      </div>

      {/* 数据表规模 + SMTP 连通性测试 */}
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-7 bg-panel border border-border rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[14px] font-semibold text-text">数据库核心表规模</h2>
            <button
              type="button"
              onClick={() => void load()}
              className="text-[12px] text-brand hover:underline"
            >
              重新采集
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            {health.tables.map((t) => (
              <div
                key={t.name}
                className="px-3.5 py-2.5 rounded-lg bg-bg/60 border border-border-soft"
              >
                <div className="text-[11px] text-text-mute truncate">{t.name}</div>
                <div className="mt-1 text-[17px] font-semibold text-text tabular-nums">
                  {t.count.toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="col-span-5 bg-panel border border-border rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-[14px] font-semibold text-text">SMTP 邮件连通性测试</h2>
            <p className="text-[11.5px] text-text-mute mt-0.5">
              当前状态：{health.runtime.smtpConfigured ? "已配置 SMTP" : "未配置 SMTP"}
            </p>
          </div>
          <form onSubmit={(e) => void sendTestMail(e)} className="space-y-3">
            <input
              type="email"
              value={testTo}
              onChange={(e) => setTestTo(e.target.value)}
              placeholder="输入测试收件邮箱…"
              className="w-full h-9 px-3 rounded-lg border border-border bg-bg text-[12.5px] outline-none focus:border-brand focus:bg-panel"
            />
            {mailMsg && (
              <div
                className={`text-[12px] ${
                  mailMsg.tone === "ok" ? "text-success" : "text-danger"
                }`}
              >
                {mailMsg.text}
              </div>
            )}
            <button
              type="submit"
              disabled={sending || !testTo.trim() || !health.runtime.smtpConfigured}
              className="px-4 h-8 rounded-lg bg-brand hover:bg-brand-strong text-white text-[12.5px] font-medium disabled:opacity-50"
            >
              {sending ? "发送中…" : "发送测试邮件"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

function QueueCard({ title, stat }: { title: string; stat: QueueStat }) {
  const cells = [
    { label: "等待中", value: stat.waiting, cls: "text-text" },
    { label: "执行中", value: stat.active, cls: "text-brand" },
    { label: "延迟", value: stat.delayed, cls: "text-warn" },
    { label: "已完成", value: stat.completed, cls: "text-success" },
    { label: "失败", value: stat.failed, cls: stat.failed > 0 ? "text-danger" : "text-text-mute" },
  ];
  return (
    <div className="bg-panel border border-border rounded-xl p-4">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[13px] font-semibold text-text">{title}</span>
        <span
          className={`px-2 py-0.5 rounded-full text-[10.5px] ${
            stat.ok ? "bg-success/10 text-success" : "bg-danger/10 text-danger"
          }`}
        >
          {stat.ok ? "在线" : "离线"}
        </span>
      </div>
      <div className="grid grid-cols-5 gap-2 text-center">
        {cells.map((c) => (
          <div key={c.label} className="py-2 rounded-lg bg-bg/60">
            <div className={`text-[16px] font-semibold tabular-nums ${c.cls}`}>
              {c.value}
            </div>
            <div className="text-[10.5px] text-text-mute mt-0.5">{c.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// =============================================================================
// 6. 网站设置 & 运行环境
// =============================================================================

export function SiteSettingsPanel({ opsFetch }: { opsFetch: OpsFetcher }) {
  const [settings, setSettings] = useState<SiteSettingsData | null>(null);
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void opsFetch<{ settings: SiteSettingsData; runtime: RuntimeInfo }>("/settings")
      .then((res) => {
        setSettings(res.settings);
        setRuntime(res.runtime);
      })
      .catch((e) => setErr((e as Error).message || "加载设置失败"));
  }, [opsFetch]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setSavedNotice(null);
    setErr(null);
    try {
      const res = await opsFetch<{ settings: SiteSettingsData }>("/settings", {
        method: "PATCH",
        body: settings,
      });
      setSettings(res.settings);
      setSavedNotice("网站设置已保存，前台实时生效");
    } catch (e) {
      setErr((e as Error).message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  if (!settings) {
    return (
      <div className="bg-panel border border-border rounded-xl p-10 text-center text-[13px] text-text-mute">
        {err || "加载中…"}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 1. 站点基础与运营设置 */}
      <form
        onSubmit={(e) => void save(e)}
        className="bg-panel border border-border rounded-xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-border-soft flex items-center justify-between gap-4">
          <div>
            <h2 className="text-[14.5px] font-semibold text-text">站点基础与运营设置</h2>
            <p className="text-[12px] text-text-mute mt-0.5">
              修改后持久化到 Postgres，注册开关与全站顶部公告实时生效
            </p>
          </div>
          <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-bg border border-border text-text-mute shrink-0">
            实时热生效
          </span>
        </div>

        <div className="px-6 divide-y divide-border-soft">
          {/* 站点名称 */}
          <div className="py-4 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-3 md:gap-8 items-start">
            <div>
              <label className="block text-[13px] font-medium text-text">站点名称</label>
              <p className="text-[12px] text-text-mute mt-0.5">
                显示在导航栏、浏览器标题与公开页
              </p>
            </div>
            <div>
              <input
                value={settings.siteName}
                onChange={(e) => setSettings({ ...settings, siteName: e.target.value })}
                maxLength={40}
                className="w-full max-w-[360px] h-9 px-3 rounded-lg border border-border bg-bg text-[13px] text-text outline-none focus:border-brand focus:bg-panel transition-colors"
              />
            </div>
          </div>

          {/* 开放注册 */}
          <div className="py-4 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-3 md:gap-8 items-start">
            <div>
              <div className="text-[13px] font-medium text-text">开放新用户注册</div>
              <p className="text-[12px] text-text-mute mt-0.5">
                关闭后新用户无法通过邮箱密码注册，已有账号不受影响
              </p>
            </div>
            <div className="pt-0.5">
              <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                <Checkbox
                  checked={settings.registrationEnabled}
                  onChange={(checked) =>
                    setSettings({ ...settings, registrationEnabled: checked })
                  }
                />
                <span className="text-[13px] text-text">
                  {settings.registrationEnabled ? "允许新用户注册" : "已暂停新用户注册"}
                </span>
              </label>
            </div>
          </div>

          {/* 新用户默认套餐 */}
          <div className="py-4 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-3 md:gap-8 items-start">
            <div>
              <div className="text-[13px] font-medium text-text">新用户默认套餐</div>
              <p className="text-[12px] text-text-mute mt-0.5">
                新注册账号初始分配的配额档位
              </p>
            </div>
            <div>
              <Select
                value={settings.defaultPlan}
                onChange={(v) =>
                  setSettings({
                    ...settings,
                    defaultPlan: v as "free" | "pro" | "team",
                  })
                }
                className="w-[200px]"
                options={[
                  { value: "free", label: "Free（免费版）" },
                  { value: "pro", label: "Pro（专业版）" },
                  { value: "team", label: "Max（旗舰版）" },
                ]}
              />
            </div>
          </div>

          {/* 全站顶部公告 */}
          <div className="py-4 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-3 md:gap-8 items-start">
            <div>
              <label className="block text-[13px] font-medium text-text">全站顶部公告</label>
              <p className="text-[12px] text-text-mute mt-0.5">
                留空则隐藏；填写后在前台顶部展示，支持用户手动关闭
              </p>
            </div>
            <div className="max-w-[600px] space-y-2">
              <textarea
                value={settings.announcement}
                onChange={(e) =>
                  setSettings({ ...settings, announcement: e.target.value })
                }
                rows={3}
                maxLength={300}
                placeholder="例如：本周六凌晨 2:00 系统维护约 10 分钟…"
                className="w-full p-3 rounded-lg border border-border bg-bg text-[12.5px] text-text outline-none focus:border-brand focus:bg-panel resize-none transition-colors"
              />
              {settings.announcement.trim() && (
                <div className="px-3 py-2 rounded-lg bg-brand-soft/70 border border-brand/25 text-[12px] text-brand flex items-center gap-2">
                  <span className="px-1.5 py-0.5 rounded bg-brand text-white text-[10px] shrink-0">
                    效果预览
                  </span>
                  <span className="truncate">{settings.announcement.trim()}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="px-6 py-3 bg-bg/40 border-t border-border-soft flex items-center justify-between gap-4">
          <div className="text-[12px]">
            {err && <span className="text-danger">{err}</span>}
            {savedNotice && <span className="text-success">{savedNotice}</span>}
          </div>
          <button
            type="submit"
            disabled={saving}
            className="px-4 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium disabled:opacity-50 shrink-0 transition-colors"
          >
            {saving ? "保存中…" : "保存运营设置"}
          </button>
        </div>
      </form>

      {/* 2. 登录 / 注册防刷验证 */}
      <SecuritySettingsCard opsFetch={opsFetch} />

      {/* 3. 运行环境只读状态（3 列紧凑网格） */}
      <div className="bg-panel border border-border rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-border-soft flex items-center justify-between">
          <div>
            <h2 className="text-[14.5px] font-semibold text-text">运行环境只读信息</h2>
            <p className="text-[12px] text-text-mute mt-0.5">
              由服务器环境变量注入，修改需更新容器配置
            </p>
          </div>
        </div>
        {runtime && (
          <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {[
              { label: "运行模式", value: runtime.appMode },
              { label: "公开域名", value: runtime.appPublicUrl || "未配置" },
              { label: "默认 LLM 模型", value: runtime.llmModel || "未配置" },
              { label: "LLM 网关", value: runtime.llmBaseUrl || "未配置" },
              {
                label: "第三方登录",
                value:
                  runtime.oauthProviders.length > 0
                    ? runtime.oauthProviders.join(" / ")
                    : "未启用",
              },
              {
                label: "SMTP 邮件",
                value: runtime.smtpConfigured ? "已配置" : "未配置",
              },
            ].map((item) => (
              <div
                key={item.label}
                className="px-4 py-3 rounded-lg bg-bg/60 border border-border-soft min-w-0"
              >
                <div className="text-[11.5px] text-text-mute">{item.label}</div>
                <div
                  className="text-[13px] font-medium text-text mt-1 truncate font-mono"
                  title={item.value}
                >
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SecuritySettingsCard({ opsFetch }: { opsFetch: OpsFetcher }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [powEnabled, setPowEnabled] = useState(true);
  const [powDifficulty, setPowDifficulty] = useState("18");
  const [turnstileEnabled, setTurnstileEnabled] = useState(true);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState("");
  const [turnstileSecretKey, setTurnstileSecretKey] = useState("");
  const [configured, setConfigured] = useState(false);
  const [secretPreview, setSecretPreview] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await opsFetch<{
        powEnabled: boolean;
        powDifficulty: number;
        turnstileEnabled: boolean;
        turnstileConfigured: boolean;
        turnstileSiteKey: string;
        hasTurnstileSecret: boolean;
        turnstileSecretPreview: string;
      }>("/settings/security");
      setPowEnabled(d.powEnabled);
      setPowDifficulty(String(d.powDifficulty));
      setTurnstileEnabled(d.turnstileEnabled);
      setTurnstileSiteKey(d.turnstileSiteKey);
      setConfigured(d.turnstileConfigured);
      setSecretPreview(d.hasTurnstileSecret ? d.turnstileSecretPreview : "");
    } finally {
      setLoading(false);
    }
  }, [opsFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const d = await opsFetch<{
        turnstileConfigured: boolean;
        hasTurnstileSecret: boolean;
        turnstileSecretPreview: string;
      }>("/settings/security", {
        method: "PATCH",
        body: {
          powEnabled,
          powDifficulty: Number(powDifficulty) || 18,
          turnstileEnabled,
          turnstileSiteKey: turnstileSiteKey.trim(),
          turnstileSecretKey: turnstileSecretKey.trim() || undefined,
        },
      });
      setTurnstileSecretKey("");
      setConfigured(d.turnstileConfigured);
      setSecretPreview(d.hasTurnstileSecret ? d.turnstileSecretPreview : "");
      setMsg({ tone: "ok", text: "登录与注册安全验证配置已保存并热生效" });
    } catch (e) {
      setMsg({
        tone: "err",
        text: e instanceof Error ? e.message : "保存失败",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-panel border border-border rounded-xl overflow-hidden">
      <div className="px-6 py-4 border-b border-border-soft flex items-center justify-between gap-4">
        <div>
          <h2 className="text-[14.5px] font-semibold text-text">登录 / 注册防刷验证</h2>
          <p className="text-[12px] text-text-mute mt-0.5">
            防止注册机批量注册与撞库攻击，支持工作量证明与 Cloudflare Turnstile 双层互补
          </p>
        </div>
        <span
          className={`text-[11px] px-2.5 py-0.5 rounded-full shrink-0 font-medium ${
            configured
              ? "bg-success/15 text-success"
              : "bg-bg border border-border text-text-mute"
          }`}
        >
          {configured ? "Turnstile + PoW 已启用" : powEnabled ? "仅 PoW 生效" : "未开启"}
        </span>
      </div>

      {loading ? (
        <div className="py-8 text-[12.5px] text-text-mute text-center">加载中…</div>
      ) : (
        <>
          <div className="px-6 divide-y divide-border-soft">
            {/* PoW 行 */}
            <div className="py-4 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-3 md:gap-8 items-start">
              <div>
                <div className="text-[13px] font-medium text-text">工作量证明（PoW）</div>
                <p className="text-[12px] text-text-mute mt-0.5">
                  浏览器后台静默计算，默认 18 bit 约 200ms，大幅拉高批量脚本算力成本
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-5 pt-0.5">
                <label className="inline-flex items-center gap-2 cursor-pointer text-[13px] text-text">
                  <Checkbox checked={powEnabled} onChange={setPowEnabled} />
                  <span>{powEnabled ? "已开启" : "已关闭"}</span>
                </label>
                <div className="flex items-center gap-2 text-[12.5px]">
                  <span className="text-text-mute">难度</span>
                  <input
                    type="number"
                    min={12}
                    max={24}
                    value={powDifficulty}
                    onChange={(e) => setPowDifficulty(e.target.value)}
                    className="w-20 h-9 px-2.5 rounded-lg bg-bg border border-border text-[13px] tabular-nums text-text outline-none focus:border-brand focus:bg-panel"
                  />
                  <span className="text-text-mute">bit（推荐 16–20）</span>
                </div>
              </div>
            </div>

            {/* Cloudflare Turnstile 行 */}
            <div className="py-4 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-3 md:gap-8 items-start">
              <div>
                <div className="text-[13px] font-medium text-text">Cloudflare Turnstile</div>
                <p className="text-[12px] text-text-mute mt-0.5">
                  无感人机验证，填写 Site Key 与 Secret Key 后自动在登录/注册页启用
                </p>
              </div>
              <div className="space-y-3 max-w-[680px]">
                <label className="inline-flex items-center gap-2 cursor-pointer text-[13px] text-text pt-0.5">
                  <Checkbox
                    checked={turnstileEnabled}
                    onChange={setTurnstileEnabled}
                  />
                  <span>启用 Cloudflare Turnstile 人机验证</span>
                </label>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium text-text-soft">
                      Site Key（客户端公钥）
                    </span>
                    <input
                      type="text"
                      value={turnstileSiteKey}
                      onChange={(e) => setTurnstileSiteKey(e.target.value)}
                      placeholder="0x4AAAAAAA..."
                      className="w-full h-9 px-3 rounded-lg bg-bg border border-border text-[12.5px] font-mono text-text outline-none focus:border-brand focus:bg-panel transition-colors"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium text-text-soft flex items-center justify-between gap-2">
                      <span>Secret Key（服务端私钥）</span>
                      {secretPreview && (
                        <span className="text-[11px] text-success font-normal font-mono">
                          已存 {secretPreview}
                        </span>
                      )}
                    </span>
                    <input
                      type="password"
                      value={turnstileSecretKey}
                      onChange={(e) => setTurnstileSecretKey(e.target.value)}
                      placeholder="留空则保留当前已存 Secret Key"
                      className="w-full h-9 px-3 rounded-lg bg-bg border border-border text-[12.5px] font-mono text-text outline-none focus:border-brand focus:bg-panel transition-colors"
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <div className="px-6 py-3 bg-bg/40 border-t border-border-soft flex items-center justify-between gap-4">
            <div className="text-[12px]">
              {msg && (
                <span className={msg.tone === "ok" ? "text-success" : "text-danger"}>
                  {msg.text}
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="px-4 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium disabled:opacity-50 shrink-0 transition-colors"
            >
              {saving ? "保存中…" : "保存防刷配置"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="py-2 flex items-center justify-between gap-4">
      <dt className="text-text-mute shrink-0">{label}</dt>
      <dd className="text-text font-medium truncate text-right" title={value}>
        {value}
      </dd>
    </div>
  );
}
