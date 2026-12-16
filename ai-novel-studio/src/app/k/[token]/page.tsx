"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { apiBase } from "@/lib/api";
import { useTheme } from "@/lib/theme-context";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  IconBooks,
  IconChartBar,
  IconHistory,
  IconLogo,
  IconRefresh,
  IconSettings,
  IconSparkle,
  IconUsers,
} from "@/components/icons";
import {
  AiMonitorPanel,
  OverviewPanel,
  SiteSettingsPanel,
  SystemHealthPanel,
  UsersPanel,
  WorksPanel,
} from "./panels";
import { BillingPanel } from "./billing-panel";
import type { OpsFetcher, OpsTab, OverviewData } from "./types";

const SESSION_KEY_PREFIX = "ai-novel:ops-key:";

class OpsHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const NAV_GROUPS: Array<{
  title: string;
  items: Array<{
    key: OpsTab;
    label: string;
    desc: string;
    icon: React.ComponentType<{ width?: number; height?: number; className?: string }>;
  }>;
}> = [
  {
    title: "运营监控",
    items: [
      { key: "overview", label: "运营总览", desc: "核心指标、趋势与成本", icon: IconChartBar },
      { key: "ai", label: "AI 监控日志", desc: "模型消耗与任务流水", icon: IconHistory },
    ],
  },
  {
    title: "用户与内容",
    items: [
      { key: "users", label: "用户管理", desc: "套餐、配额与账号详情", icon: IconUsers },
      { key: "works", label: "全站作品", desc: "作品产出与活跃度", icon: IconBooks },
      { key: "billing", label: "财务与支付", desc: "订单流水与支付宝当面付", icon: IconSparkle },
    ],
  },
  {
    title: "系统与配置",
    items: [
      { key: "system", label: "系统与队列", desc: "DB / Redis / 队列 / SMTP", icon: IconSparkle },
      { key: "settings", label: "网站设置", desc: "注册开关与全站公告", icon: IconSettings },
    ],
  },
];

export default function OpsConsolePage() {
  const params = useParams();
  const token = typeof params?.token === "string" ? params.token : "";
  const { theme, setTheme } = useTheme();

  const [phase, setPhase] = useState<"loading" | "not_found" | "locked" | "ready">(
    "loading",
  );
  const [opsKey, setOpsKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [tab, setTab] = useState<OpsTab>("overview");
  const [days, setDays] = useState<7 | 14 | 30>(14);

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const opsFetch: OpsFetcher = useCallback(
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
          const j = (await res.json()) as {
            error?: { message?: string };
            message?: string;
          };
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
    async (opts?: { keyOverride?: string; daysOverride?: 7 | 14 | 30 }) => {
      setRefreshing(true);
      try {
        const d = opts?.daysOverride ?? days;
        const data = await opsFetch<OverviewData>(`/overview?days=${d}`, {
          keyOverride: opts?.keyOverride,
        });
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
            if (opts?.keyOverride) setKeyError("访问密钥不正确");
            return;
          }
        }
        setKeyError((e as Error).message || "加载失败");
      } finally {
        setRefreshing(false);
      }
    },
    [opsFetch, days],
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
    void loadOverview({ keyOverride: saved || undefined });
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
    await loadOverview({ keyOverride: trimmed });
  };

  if (phase === "loading") {
    return (
      <div className="flex-1 grid place-items-center bg-bg text-text-mute text-[13px]">
        正在加载运营数据…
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
          className="w-[380px] max-w-full bg-panel border border-border rounded-2xl shadow-sm p-7 space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-brand text-white grid place-items-center shrink-0">
              <IconLogo width={18} height={18} />
            </div>
            <div>
              <div className="text-[15px] font-semibold text-text">运营控制台验证</div>
              <div className="text-[11.5px] text-text-mute">
                请使用管理员账号登录，或输入访问密钥解锁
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

  const currentMeta =
    NAV_GROUPS.flatMap((g) => g.items).find((i) => i.key === tab) ??
    NAV_GROUPS[0].items[0];
  const queueOk = overview?.queues.aiTasks.ok ?? true;
  const queueBusy =
    (overview?.queues.aiTasks.waiting ?? 0) + (overview?.queues.aiTasks.active ?? 0);

  return (
    <div className="flex-1 flex min-h-0 bg-bg overflow-hidden">
      {/* 左侧控制台导航栏 */}
      <aside className="w-[228px] bg-panel border-r border-border flex flex-col shrink-0">
        <Link
          href="/"
          className="h-14 px-5 flex items-center gap-2.5 border-b border-border-soft"
          title="返回创作工作台"
        >
          <div className="w-8 h-8 rounded-lg bg-brand text-white grid place-items-center shrink-0">
            <IconLogo width={16} height={16} />
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-[14px] text-text leading-tight truncate">
              AI小说工坊
            </div>
            <div className="text-[10.5px] text-brand font-medium leading-tight mt-0.5">
              运营控制台
            </div>
          </div>
        </Link>

        <nav className="flex-1 px-3 py-4 space-y-5 overflow-y-auto">
          {NAV_GROUPS.map((group) => (
            <div key={group.title}>
              <div className="px-3 mb-1.5 text-[10.5px] font-medium uppercase tracking-wider text-text-mute">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.key;
                  const failCount =
                    item.key === "ai" ? (overview?.kpis.aiFailed ?? 0) : 0;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setTab(item.key)}
                      className={`w-full flex items-center gap-2.5 h-9 px-3 rounded-lg text-[13px] transition-colors ${
                        active
                          ? "bg-brand-soft text-brand font-medium"
                          : "text-text-soft hover:bg-bg hover:text-text"
                      }`}
                    >
                      <Icon width={15} height={15} className="shrink-0" />
                      <span className="flex-1 text-left truncate">{item.label}</span>
                      {failCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-danger/15 text-danger text-[10px] tabular-nums">
                          {failCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* 底部系统状态卡 */}
        <div className="m-3 p-3 rounded-xl border border-border bg-bg/60 text-[11.5px] space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-text-mute">系统状态</span>
            <span className="inline-flex items-center gap-1.5 text-success font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-success" />
              {queueOk ? "运行正常" : "需检查"}
            </span>
          </div>
          <div className="flex items-center justify-between text-text-soft">
            <span>AI 队列</span>
            <span className="tabular-nums">{queueBusy === 0 ? "空闲" : `${queueBusy} 排队`}</span>
          </div>
          {overview?.identity.email && (
            <div className="pt-1.5 border-t border-border-soft text-[11px] text-text-mute truncate">
              {overview.identity.email}
            </div>
          )}
        </div>
      </aside>

      {/* 右侧主内容区 */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <header className="h-14 bg-panel border-b border-border px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h1 className="text-[15px] font-semibold text-text leading-tight">
              {currentMeta.label}
            </h1>
            <p className="text-[11.5px] text-text-mute leading-tight mt-0.5">
              {currentMeta.desc}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="h-8 px-3 rounded-lg border border-border bg-panel hover:border-brand text-[12px] text-text-soft hover:text-text whitespace-nowrap"
            >
              {theme === "dark" ? "浅色模式" : "深色模式"}
            </button>
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={refreshing}
              className="h-8 px-3 rounded-lg border border-border bg-panel hover:border-brand text-[12px] text-text-soft hover:text-brand inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <IconRefresh
                width={13}
                height={13}
                className={refreshing ? "animate-spin" : ""}
              />
              刷新数据
            </button>
            <Link
              href="/"
              className="h-8 px-3 rounded-lg bg-bg hover:bg-border text-[12px] text-text-soft inline-flex items-center whitespace-nowrap"
            >
              返回前台
            </Link>
          </div>
        </header>

        <ScrollArea className="flex-1 min-h-0">
          <div className="max-w-[1320px] mx-auto px-6 py-6">
            {tab === "overview" && overview && (
              <OverviewPanel
                data={overview}
                onChangeDays={(nextDays) => {
                  setDays(nextDays);
                  void loadOverview({ daysOverride: nextDays });
                }}
                onNavigate={setTab}
              />
            )}
            {tab === "users" && <UsersPanel opsFetch={opsFetch} />}
            {tab === "works" && <WorksPanel opsFetch={opsFetch} />}
            {tab === "ai" && <AiMonitorPanel opsFetch={opsFetch} />}
            {tab === "billing" && <BillingPanel opsFetch={opsFetch} />}
            {tab === "system" && <SystemHealthPanel opsFetch={opsFetch} />}
            {tab === "settings" && <SiteSettingsPanel opsFetch={opsFetch} />}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
