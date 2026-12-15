"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { apiBase } from "@/lib/api";
import { formatCost, formatWords, relativeTime } from "@/lib/format";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { IconLogo, IconRefresh } from "@/components/icons";

type Tab = "overview" | "users" | "ai" | "settings";

interface OverviewData {
  identity: { authBy: "email" | "key" | "single"; email?: string };
  kpis: {
    totalUsers: number;
    newUsersToday: number;
    newUsers7d: number;
    suspendedUsers: number;
    dau: number;
    wau: number;
    totalWorks: number;
    totalChapters: number;
    totalWords: number;
    totalAiTasks: number;
    aiSucceeded: number;
    aiFailed: number;
    aiRunning: number;
    totalCostMicroUsd: number;
    totalTokensIn: number;
    totalTokensOut: number;
  };
  dailyTrend: Array<{
    day: string;
    newUsers: number;
    activeUsers: number;
    wordsWritten: number;
    aiCalls: number;
  }>;
  aiByType: Array<{ type: string; count: number }>;
}

interface UserRow {
  id: string;
  email: string;
  displayName: string | null;
  plan: string;
  isSuspended: boolean;
  hasPassword: boolean;
  providers: string[];
  worksCount: number;
  chaptersCount: number;
  totalWords: number;
  minutesActive: number;
  aiTasksCount: number;
  costMicroUsd: number;
  lastSeenAt: string | null;
  createdAt: string;
}

interface UsersResp {
  total: number;
  page: number;
  pageSize: number;
  items: UserRow[];
}

interface AiTaskRow {
  id: string;
  type: string;
  status: string;
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costMicroUsd: number | null;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
  userEmail: string;
  userName: string | null;
  workTitle: string | null;
}

interface SiteSettingsData {
  siteName: string;
  registrationEnabled: boolean;
  defaultPlan: "free" | "pro" | "team";
  announcement: string;
}

interface RuntimeInfo {
  appMode: string;
  llmBaseUrl: string;
  llmModel: string;
  llmMock: boolean;
  llmThinking: string;
  oauthProviders: string[];
  smtpConfigured: boolean;
  appPublicUrl: string;
  uptimeSeconds: number;
  nodeVersion: string;
}

const SESSION_KEY_PREFIX = "ai-novel:ops-key:";

class OpsHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export default function OpsConsolePage() {
  const params = useParams();
  const token = typeof params?.token === "string" ? params.token : "";

  const [phase, setPhase] = useState<"loading" | "not_found" | "locked" | "ready">(
    "loading",
  );
  const [opsKey, setOpsKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const opsFetch = useCallback(
    async <T,>(
      subpath: string,
      init?: { method?: string; body?: unknown; keyOverride?: string },
    ): Promise<T> => {
      const headers: Record<string, string> = {};
      const key = init?.keyOverride ?? opsKey;
      if (key) headers["x-ops-key"] = key;
      if (init?.body !== undefined) headers["content-type"] = "application/json";

      const res = await fetch(`${apiBase()}/k/${encodeURIComponent(token)}${subpath}`, {
        method: init?.method ?? "GET",
        credentials: "include",
        headers,
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const j = (await res.json()) as { error?: { message?: string }; message?: string };
          msg = j.error?.message ?? j.message ?? msg;
        } catch {
          // ignore
        }
        throw new OpsHttpError(res.status, msg);
      }
      return (await res.json()) as T;
    },
    [token, opsKey],
  );

  const loadOverview = useCallback(
    async (keyOverride?: string) => {
      setRefreshing(true);
      try {
        const data = await opsFetch<OverviewData>("/overview", { keyOverride });
        setOverview(data);
        setPhase("ready");
        setKeyError(null);
      } catch (e) {
        if (e instanceof OpsHttpError) {
          if (e.status === 404) {
            setPhase("not_found");
            return;
          }
          if (e.status === 401) {
            setPhase("locked");
            if (keyOverride) setKeyError("访问密钥不正确");
            return;
          }
        }
        setKeyError((e as Error).message || "加载失败");
      } finally {
        setRefreshing(false);
      }
    },
    [opsFetch],
  );

  useEffect(() => {
    if (!token) {
      setPhase("not_found");
      return;
    }
    const saved =
      typeof window !== "undefined"
        ? sessionStorage.getItem(SESSION_KEY_PREFIX + token) ?? ""
        : "";
    if (saved) setOpsKey(saved);
    void loadOverview(saved || undefined);
  }, [token, loadOverview]);

  const submitKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = keyInput.trim();
    if (!trimmed) return;
    setKeyError(null);
    setOpsKey(trimmed);
    if (typeof window !== "undefined") {
      sessionStorage.setItem(SESSION_KEY_PREFIX + token, trimmed);
    }
    await loadOverview(trimmed);
  };

  if (phase === "loading") {
    return (
      <div className="flex-1 grid place-items-center bg-bg text-text-mute text-[13px]">
        正在加载…
      </div>
    );
  }

  if (phase === "not_found") {
    return (
      <div className="flex-1 grid place-items-center bg-bg p-6">
        <div className="text-center">
          <div className="text-[48px] font-semibold text-text-mute leading-none">404</div>
          <p className="mt-3 text-[13px] text-text-soft">页面不存在</p>
          <Link
            href="/"
            className="mt-5 inline-flex items-center px-4 h-8 rounded-lg bg-brand text-white text-[12.5px] hover:bg-brand-strong"
          >
            返回首页
          </Link>
        </div>
      </div>
    );
  }

  if (phase === "locked") {
    return (
      <div className="flex-1 grid place-items-center bg-bg p-6">
        <form
          onSubmit={(e) => void submitKey(e)}
          className="w-[360px] max-w-full bg-panel border border-border rounded-2xl shadow-sm p-6 space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-brand text-white grid place-items-center shrink-0">
              <IconLogo width={16} height={16} />
            </div>
            <div>
              <div className="text-[14px] font-semibold text-text">访问验证</div>
              <div className="text-[11.5px] text-text-mute">
                请使用管理员账号登录，或输入访问密钥
              </div>
            </div>
          </div>
          <input
            type="password"
            autoFocus
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder="输入 OPS_ACCESS_KEY"
            className="w-full h-10 px-3 rounded-lg border border-border bg-bg text-[13px] outline-none focus:border-brand focus:bg-panel"
          />
          {keyError && <div className="text-[12px] text-danger">{keyError}</div>}
          <button
            type="submit"
            disabled={refreshing || !keyInput.trim()}
            className="w-full h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium disabled:opacity-50"
          >
            {refreshing ? "验证中…" : "解锁进入"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-bg">
      {/* 顶栏 */}
      <header className="h-14 bg-panel border-b border-border px-6 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/"
            className="flex items-center gap-2 shrink-0 whitespace-nowrap"
            title="返回应用首页"
          >
            <div className="w-7 h-7 rounded-lg bg-brand text-white grid place-items-center shrink-0">
              <IconLogo width={15} height={15} />
            </div>
            <span className="font-semibold text-[14.5px] text-text">
              AI小说工坊
            </span>
          </Link>
          <span className="px-2 py-0.5 rounded-md bg-brand-soft text-brand text-[11px] font-medium whitespace-nowrap shrink-0">
            运营控制台
          </span>
        </div>

        <nav className="flex items-center gap-1 bg-bg rounded-lg p-1 shrink-0">
          {(
            [
              { key: "overview", label: "运营概览" },
              { key: "users", label: "用户与使用" },
              { key: "ai", label: "AI 任务日志" },
              { key: "settings", label: "网站设置" },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-3.5 py-1.5 rounded-md text-[12.5px] transition-colors whitespace-nowrap shrink-0 ${
                tab === t.key
                  ? "bg-panel text-brand font-medium shadow-sm"
                  : "text-text-soft hover:text-text"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          {overview?.identity.email && (
            <span className="text-[11.5px] text-text-mute whitespace-nowrap">
              {overview.identity.email}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={refreshing}
            className="h-8 px-3 rounded-lg border border-border bg-panel hover:border-brand text-[12px] text-text-soft hover:text-brand inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <IconRefresh width={13} height={13} className={refreshing ? "animate-spin" : ""} />
            刷新
          </button>
        </div>
      </header>

      <ScrollArea className="flex-1 min-h-0">
        <div className="max-w-[1280px] mx-auto px-6 py-6">
          {tab === "overview" && overview && <OverviewPanel data={overview} />}
          {tab === "users" && <UsersPanel opsFetch={opsFetch} />}
          {tab === "ai" && <AiTasksPanel opsFetch={opsFetch} />}
          {tab === "settings" && <SiteSettingsPanel opsFetch={opsFetch} />}
        </div>
      </ScrollArea>
    </div>
  );
}

// =============================================================================
// Tab 1: 运营概览
// =============================================================================

function OverviewPanel({ data }: { data: OverviewData }) {
  const { kpis, dailyTrend, aiByType } = data;
  const [metric, setMetric] = useState<"aiCalls" | "wordsWritten" | "activeUsers" | "newUsers">(
    "aiCalls",
  );
  const successRate =
    kpis.totalAiTasks > 0
      ? Math.round((kpis.aiSucceeded / kpis.totalAiTasks) * 100)
      : 100;

  const maxVal = useMemo(
    () => Math.max(1, ...dailyTrend.map((d) => d[metric])),
    [dailyTrend, metric],
  );
  const maxTypeCount = useMemo(
    () => Math.max(1, ...aiByType.map((t) => t.count)),
    [aiByType],
  );

  return (
    <div className="space-y-5">
      {/* KPI 卡片 */}
      <div className="grid grid-cols-4 gap-4">
        <KpiCard
          label="总注册用户"
          value={kpis.totalUsers.toLocaleString()}
          sub={`今日 +${kpis.newUsersToday} · 近 7 日 +${kpis.newUsers7d}${kpis.suspendedUsers > 0 ? ` · 停用 ${kpis.suspendedUsers}` : ""}`}
        />
        <KpiCard
          label="活跃用户（DAU / WAU）"
          value={`${kpis.dau} / ${kpis.wau}`}
          sub="统计口径：有实际写作或 AI 调用记录"
        />
        <KpiCard
          label="全站内容规模"
          value={formatWords(kpis.totalWords)}
          sub={`${kpis.totalWorks} 部作品 · ${kpis.totalChapters} 个章节`}
        />
        <KpiCard
          label="AI 调用与估算成本"
          value={`${kpis.totalAiTasks.toLocaleString()} 次`}
          sub={`成功率 ${successRate}% · 估算 ${formatCost(kpis.totalCostMicroUsd)} · 失败 ${kpis.aiFailed}`}
        />
      </div>

      {/* 14 天趋势 + 任务类型分布 */}
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-8 bg-panel border border-border rounded-xl p-5">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-[14px] font-semibold text-text">近 14 天运营趋势</h2>
              <p className="text-[11.5px] text-text-mute mt-0.5">按 UTC+8 自然日汇总</p>
            </div>
            <div className="flex items-center gap-1 bg-bg p-0.5 rounded-lg">
              {(
                [
                  { k: "aiCalls", l: "AI 调用" },
                  { k: "wordsWritten", l: "写作字数" },
                  { k: "activeUsers", l: "活跃用户" },
                  { k: "newUsers", l: "新增用户" },
                ] as const
              ).map((m) => (
                <button
                  key={m.k}
                  type="button"
                  onClick={() => setMetric(m.k)}
                  className={`px-2.5 h-7 rounded-md text-[11.5px] whitespace-nowrap transition-colors ${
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

          <div className="h-[210px] flex items-end gap-2 pt-4">
            {dailyTrend.map((d) => {
              const v = d[metric];
              const pct = Math.max(v > 0 ? 6 : 2, Math.round((v / maxVal) * 100));
              return (
                <div
                  key={d.day}
                  className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end min-w-0"
                  title={`${d.day}: ${v.toLocaleString()}`}
                >
                  <span className="text-[10px] text-text-mute tabular-nums">
                    {v > 0 ? (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v) : ""}
                  </span>
                  <div className="w-full flex-1 flex items-end">
                    <div
                      className={`w-full rounded-t-md transition-all ${
                        v > 0 ? "bg-brand/85 hover:bg-brand" : "bg-border/60"
                      }`}
                      style={{ height: `${pct}%` }}
                    />
                  </div>
                  <span className="text-[10px] text-text-mute tabular-nums">
                    {d.day.slice(5)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="col-span-4 bg-panel border border-border rounded-xl p-5 flex flex-col">
          <h2 className="text-[14px] font-semibold text-text mb-1">AI 功能使用分布</h2>
          <p className="text-[11.5px] text-text-mute mb-4">
            累计输入 {(kpis.totalTokensIn / 1000).toFixed(1)}k / 输出{" "}
            {(kpis.totalTokensOut / 1000).toFixed(1)}k tokens
          </p>
          {aiByType.length === 0 ? (
            <div className="flex-1 grid place-items-center text-[12px] text-text-mute">
              暂无 AI 调用记录
            </div>
          ) : (
            <div className="space-y-2.5">
              {aiByType.map((t) => (
                <div key={t.type} className="text-[12px]">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-text-soft truncate">{t.type}</span>
                    <span className="text-text font-medium tabular-nums shrink-0">
                      {t.count}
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
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="bg-panel border border-border rounded-xl p-4">
      <div className="text-[12px] text-text-mute">{label}</div>
      <div className="mt-1.5 text-[24px] font-semibold text-text tabular-nums tracking-tight">
        {value}
      </div>
      <div className="mt-1.5 text-[11.5px] text-text-soft truncate" title={sub}>
        {sub}
      </div>
    </div>
  );
}

// =============================================================================
// Tab 2: 用户管理与使用情况
// =============================================================================

function UsersPanel({
  opsFetch,
}: {
  opsFetch: <T>(
    subpath: string,
    init?: { method?: string; body?: unknown },
  ) => Promise<T>;
}) {
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState("all");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [resp, setResp] = useState<UsersResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set("q", q.trim());
      if (plan !== "all") qs.set("plan", plan);
      if (status !== "all") qs.set("status", status);
      qs.set("page", String(page));
      const data = await opsFetch<UsersResp>(`/users?${qs.toString()}`);
      setResp(data);
    } catch (e) {
      setErr((e as Error).message || "加载用户列表失败");
    } finally {
      setLoading(false);
    }
  }, [opsFetch, q, plan, status, page]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 200);
    return () => clearTimeout(t);
  }, [load]);

  const patchUser = async (
    id: string,
    body: { plan?: string; isSuspended?: boolean },
  ) => {
    setBusyId(id);
    setErr(null);
    try {
      await opsFetch(`/users/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
      });
      await load();
    } catch (e) {
      setErr((e as Error).message || "操作失败");
    } finally {
      setBusyId(null);
    }
  };

  const totalPages = resp ? Math.max(1, Math.ceil(resp.total / resp.pageSize)) : 1;

  return (
    <div className="bg-panel border border-border rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-border-soft flex items-center gap-3 flex-wrap">
        <input
          value={q}
          onChange={(e) => {
            setPage(1);
            setQ(e.target.value);
          }}
          placeholder="搜索邮箱 / 昵称…"
          className="h-8 w-[240px] px-3 rounded-lg border border-border bg-bg text-[12.5px] outline-none focus:border-brand focus:bg-panel"
        />
        <Select
          value={plan}
          onChange={(v) => {
            setPage(1);
            setPlan(v);
          }}
          size="sm"
          className="w-[110px]"
          options={[
            { value: "all", label: "全部套餐" },
            { value: "free", label: "Free" },
            { value: "pro", label: "Pro" },
            { value: "team", label: "Team" },
          ]}
        />
        <Select
          value={status}
          onChange={(v) => {
            setPage(1);
            setStatus(v);
          }}
          size="sm"
          className="w-[110px]"
          options={[
            { value: "all", label: "全部状态" },
            { value: "active", label: "正常" },
            { value: "suspended", label: "已停用" },
          ]}
        />
        <span className="ml-auto text-[12px] text-text-mute tabular-nums">
          共 {resp?.total ?? 0} 位用户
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
                  className={`border-t border-border-soft hover:bg-bg/40 ${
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
                  <td className="px-3 py-3">
                    <Select
                      value={u.plan}
                      disabled={busyId === u.id}
                      onChange={(nextPlan) => void patchUser(u.id, { plan: nextPlan })}
                      size="sm"
                      className="w-[88px]"
                      options={[
                        { value: "free", label: "Free" },
                        { value: "pro", label: "Pro" },
                        { value: "team", label: "Team" },
                      ]}
                    />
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
                  <td className="px-5 py-3 text-right">
                    {u.id !== "local" && (
                      <button
                        type="button"
                        disabled={busyId === u.id}
                        onClick={() =>
                          void patchUser(u.id, { isSuspended: !u.isSuspended })
                        }
                        className={`px-2.5 h-7 rounded-md border text-[11.5px] whitespace-nowrap disabled:opacity-50 ${
                          u.isSuspended
                            ? "border-success/40 text-success hover:bg-success/10"
                            : "border-border text-text-soft hover:text-danger hover:border-danger"
                        }`}
                      >
                        {u.isSuspended ? "恢复" : "停用"}
                      </button>
                    )}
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
  );
}

// =============================================================================
// Tab 3: 全站 AI 任务日志
// =============================================================================

function AiTasksPanel({
  opsFetch,
}: {
  opsFetch: <T>(
    subpath: string,
    init?: { method?: string; body?: unknown },
  ) => Promise<T>;
}) {
  const [status, setStatus] = useState("all");
  const [rows, setRows] = useState<AiTaskRow[] | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = status !== "all" ? `?status=${status}&limit=50` : "?limit=50";
      const data = await opsFetch<AiTaskRow[]>(`/ai-tasks${qs}`);
      setRows(data);
    } finally {
      setLoading(false);
    }
  }, [opsFetch, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const statusPill = (s: string) => {
    if (s === "succeeded") return "bg-success/10 text-success";
    if (s === "failed") return "bg-danger/10 text-danger";
    if (s === "running" || s === "pending") return "bg-brand-soft text-brand";
    return "bg-bg text-text-mute";
  };

  return (
    <div className="bg-panel border border-border rounded-xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-border-soft flex items-center gap-3">
        <span className="text-[13px] font-semibold text-text">最近 50 条 AI 任务</span>
        <Select
          value={status}
          onChange={setStatus}
          size="sm"
          className="w-[120px]"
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
          刷新列表
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[920px] text-[12px]">
          <thead className="bg-bg/50 text-[11px] text-text-mute">
            <tr>
              <th className="text-left font-medium px-5 py-2.5 whitespace-nowrap">时间</th>
              <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">用户</th>
              <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">作品</th>
              <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">类型</th>
              <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">状态</th>
              <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">耗时</th>
              <th className="text-right font-medium px-3 py-2.5 whitespace-nowrap">成本</th>
              <th className="text-left font-medium px-5 py-2.5 whitespace-nowrap">备注 / 报错</th>
            </tr>
          </thead>
          <tbody>
            {loading && !rows ? (
              <tr>
                <td colSpan={8} className="py-12 text-center text-text-mute">
                  加载中…
                </td>
              </tr>
            ) : !rows || rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-12 text-center text-text-mute">
                  暂无任务记录
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.id} className="border-t border-border-soft hover:bg-bg/40">
                  <td
                    className="px-5 py-2.5 text-text-mute whitespace-nowrap"
                    title={new Date(r.createdAt).toLocaleString()}
                  >
                    {relativeTime(r.createdAt)}
                  </td>
                  <td className="px-3 py-2.5 text-text truncate max-w-[160px]">
                    {r.userEmail}
                  </td>
                  <td className="px-3 py-2.5 text-text-soft truncate max-w-[140px]">
                    {r.workTitle ?? "—"}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11.5px] text-text-soft whitespace-nowrap">
                    {r.type}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span className={`px-2 py-0.5 rounded-full text-[10.5px] ${statusPill(r.status)}`}>
                      {r.status}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-text-soft whitespace-nowrap">
                    {r.durationMs != null ? `${(r.durationMs / 1000).toFixed(1)}s` : "—"}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-text-soft whitespace-nowrap">
                    {r.costMicroUsd != null ? formatCost(r.costMicroUsd) : "—"}
                  </td>
                  <td className="px-5 py-2.5 text-danger truncate max-w-[220px]" title={r.errorMessage ?? ""}>
                    {r.errorMessage || (r.model ? <span className="text-text-mute">{r.model}</span> : "—")}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// =============================================================================
// Tab 4: 网站设置 & 运行环境
// =============================================================================

function SiteSettingsPanel({
  opsFetch,
}: {
  opsFetch: <T>(
    subpath: string,
    init?: { method?: string; body?: unknown },
  ) => Promise<T>;
}) {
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
      setSavedNotice("网站设置已保存并立即生效");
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
    <div className="grid grid-cols-12 gap-5">
      <form
        onSubmit={(e) => void save(e)}
        className="col-span-7 bg-panel border border-border rounded-xl p-5 space-y-4"
      >
        <div>
          <h2 className="text-[14px] font-semibold text-text">网站运营设置</h2>
          <p className="text-[11.5px] text-text-mute mt-0.5">
            修改后持久化到数据库，注册开关与默认套餐立即生效
          </p>
        </div>

        <div>
          <label className="block text-[12px] font-medium text-text mb-1.5">
            站点名称
          </label>
          <input
            value={settings.siteName}
            onChange={(e) => setSettings({ ...settings, siteName: e.target.value })}
            maxLength={40}
            className="w-full h-9 px-3 rounded-lg border border-border bg-bg text-[13px] outline-none focus:border-brand focus:bg-panel"
          />
        </div>

        <label className="flex items-center gap-2.5 cursor-pointer select-none">
          <Checkbox
            checked={settings.registrationEnabled}
            onChange={(checked) =>
              setSettings({ ...settings, registrationEnabled: checked })
            }
          />
          <div>
            <div className="text-[13px] text-text font-medium">开放新用户注册</div>
            <div className="text-[11.5px] text-text-mute">
              关闭后新用户无法通过邮箱密码注册（已有账号正常登录）
            </div>
          </div>
        </label>

        <div>
          <label className="block text-[12px] font-medium text-text mb-1.5">
            新用户默认套餐
          </label>
          <Select
            value={settings.defaultPlan}
            onChange={(v) =>
              setSettings({
                ...settings,
                defaultPlan: v as "free" | "pro" | "team",
              })
            }
            className="w-[160px]"
            options={[
              { value: "free", label: "Free（免费版）" },
              { value: "pro", label: "Pro（专业版）" },
              { value: "team", label: "Team（团队版）" },
            ]}
          />
        </div>

        <div>
          <label className="block text-[12px] font-medium text-text mb-1.5">
            全站公告（可选）
          </label>
          <textarea
            value={settings.announcement}
            onChange={(e) =>
              setSettings({ ...settings, announcement: e.target.value })
            }
            rows={3}
            maxLength={300}
            placeholder="留空则不显示公告…"
            className="w-full p-3 rounded-lg border border-border bg-bg text-[12.5px] outline-none focus:border-brand focus:bg-panel resize-none"
          />
        </div>

        {err && <div className="text-[12px] text-danger">{err}</div>}
        {savedNotice && <div className="text-[12px] text-success">{savedNotice}</div>}

        <div className="pt-1">
          <button
            type="submit"
            disabled={saving}
            className="px-4 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium disabled:opacity-50"
          >
            {saving ? "保存中…" : "保存设置"}
          </button>
        </div>
      </form>

      {/* 运行环境自检 */}
      <div className="col-span-5 bg-panel border border-border rounded-xl p-5 space-y-3">
        <div>
          <h2 className="text-[14px] font-semibold text-text">运行环境与服务状态</h2>
          <p className="text-[11.5px] text-text-mute mt-0.5">
            来自服务端环境变量（只读）
          </p>
        </div>
        {runtime && (
          <dl className="divide-y divide-border-soft text-[12.5px]">
            <InfoRow label="运行模式" value={runtime.appMode} />
            <InfoRow label="公开域名" value={runtime.appPublicUrl || "未配置"} />
            <InfoRow label="默认 LLM 模型" value={runtime.llmModel || "未配置"} />
            <InfoRow label="LLM 网关" value={runtime.llmBaseUrl || "未配置"} />
            <InfoRow label="LLM 模式" value={runtime.llmMock ? "Mock 模拟" : "真实调用"} />
            <InfoRow
              label="第三方登录"
              value={
                runtime.oauthProviders.length > 0
                  ? runtime.oauthProviders.join(" / ")
                  : "未启用"
              }
            />
            <InfoRow
              label="SMTP 邮件"
              value={runtime.smtpConfigured ? "已配置" : "未配置"}
            />
            <InfoRow
              label="API 连续运行"
              value={`${Math.floor(runtime.uptimeSeconds / 60)} 分钟（${runtime.nodeVersion}）`}
            />
          </dl>
        )}
      </div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="py-2.5 flex items-center justify-between gap-4">
      <dt className="text-text-mute shrink-0">{label}</dt>
      <dd className="text-text font-medium truncate text-right" title={value}>
        {value}
      </dd>
    </div>
  );
}
