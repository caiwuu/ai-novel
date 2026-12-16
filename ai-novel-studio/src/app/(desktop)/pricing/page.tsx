"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { apiBase } from "@/lib/api";

interface PlanProduct {
  code: string;
  targetPlan: "pro" | "team";
  name: string;
  billingCycle: "month" | "quarter" | "year";
  cycleLabel: string;
  durationDays: number;
  amountFen: number;
  originalAmountFen?: number;
  badge?: string;
  description: string;
  features: string[];
}

interface PlanLimits {
  dailyByCategory: {
    onboarding: number;
    analysis: number;
    polish: number;
    infer: number;
    tools: number;
    other: number;
  };
  dailyTotal: number;
  monthlyCostMicroUsd: number;
}

interface CatalogResp {
  paymentEnabled: boolean;
  sandbox: boolean;
  currentPlan: string;
  planExpiresAt: string | null;
  plans: PlanProduct[];
  planLimits?: Record<"free" | "pro" | "team", PlanLimits>;
}

interface OrderDTO {
  id: string;
  outTradeNo: string;
  planCode: string;
  targetPlan: string;
  durationDays: number;
  subject: string;
  amountFen: number;
  amountYuan: string;
  provider: string;
  status: "pending" | "paid" | "closed" | "failed";
  qrCode: string | null;
  tradeNo: string | null;
  buyerLogonId: string | null;
  paidAt: string | null;
  expiresAt: string;
  createdAt: string;
}

const PLAN_NAMES: Record<string, string> = {
  free: "Free 免费版",
  pro: "Pro 专业版",
  team: "Max 旗舰版",
};

const ORDER_STATUS_META: Record<
  OrderDTO["status"],
  { label: string; cls: string }
> = {
  pending: { label: "待支付", cls: "bg-warn/15 text-warn" },
  paid: { label: "已支付", cls: "bg-success/15 text-success" },
  closed: { label: "已关闭", cls: "bg-border-soft text-text-mute" },
  failed: { label: "下单失败", cls: "bg-danger/15 text-danger" },
};

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || data?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export default function PricingPage() {
  const [catalog, setCatalog] = useState<CatalogResp | null>(null);
  const [orders, setOrders] = useState<OrderDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const [proCycle, setProCycle] = useState<"month" | "quarter" | "year">("year");
  const [teamCycle, setTeamCycle] = useState<"month" | "year">("year");

  const [creatingCode, setCreatingCode] = useState<string | null>(null);
  const [activeOrder, setActiveOrder] = useState<OrderDTO | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [remainingSec, setRemainingSec] = useState<number>(0);
  const [checking, setChecking] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const [c, o] = await Promise.all([
        apiJson<CatalogResp>("/billing/catalog"),
        apiJson<{ items: OrderDTO[] }>("/billing/orders"),
      ]);
      setCatalog(c);
      setOrders(o.items ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "加载会员信息失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // 生成本地二维码 dataURL（不依赖第三方图片服务）
  useEffect(() => {
    if (!activeOrder?.qrCode) {
      setQrDataUrl("");
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(activeOrder.qrCode, {
      width: 240,
      margin: 2,
      color: { dark: "#111827", light: "#FFFFFF" },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrder?.qrCode]);

  // 倒计时 + 2.5 秒自动轮询查单
  useEffect(() => {
    if (!activeOrder || activeOrder.status !== "pending") {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    const updateRemain = () => {
      const sec = Math.max(
        0,
        Math.floor((new Date(activeOrder.expiresAt).getTime() - Date.now()) / 1000),
      );
      setRemainingSec(sec);
    };
    updateRemain();
    const tick = setInterval(updateRemain, 1000);

    const outTradeNo = activeOrder.outTradeNo;
    pollTimerRef.current = setInterval(async () => {
      try {
        const res = await apiJson<OrderDTO>(
          `/billing/orders/${encodeURIComponent(outTradeNo)}`,
        );
        if (res.status !== "pending") {
          setActiveOrder(res);
          void loadAll();
        }
      } catch {
        // 静默重试
      }
    }, 2500);

    return () => {
      clearInterval(tick);
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [activeOrder, loadAll]);

  const handleCheckout = async (planCode: string) => {
    setCreatingCode(planCode);
    setErr(null);
    try {
      const order = await apiJson<OrderDTO>("/billing/orders", {
        method: "POST",
        body: JSON.stringify({ planCode }),
      });
      setActiveOrder(order);
      void loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "创建订单失败");
    } finally {
      setCreatingCode(null);
    }
  };

  const handleManualCheck = async () => {
    if (!activeOrder) return;
    setChecking(true);
    try {
      const res = await apiJson<OrderDTO>(
        `/billing/orders/${encodeURIComponent(activeOrder.outTradeNo)}`,
      );
      setActiveOrder(res);
      if (res.status !== "pending") {
        void loadAll();
      }
    } catch {
      // ignore
    } finally {
      setChecking(false);
    }
  };

  const proPlan = useMemo(
    () =>
      catalog?.plans.find(
        (p) => p.targetPlan === "pro" && p.billingCycle === proCycle,
      ) ?? null,
    [catalog, proCycle],
  );

  const teamPlan = useMemo(
    () =>
      catalog?.plans.find(
        (p) => p.targetPlan === "team" && p.billingCycle === teamCycle,
      ) ?? null,
    [catalog, teamCycle],
  );

  const fmtCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  return (
    <div className="space-y-8 pb-12">
      {/* 头部 + 当前套餐状态 */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-text">
            会员中心与套餐升级
          </h1>
          <p className="text-[13px] text-text-mute mt-1">
            解锁更高频的 AI 创作、润色与全书体检配额；支持支付宝扫码即时开通，续费天数自动顺延。
          </p>
        </div>

        {catalog && (
          <div className="flex items-center gap-3 px-4 py-2.5 rounded-xl bg-panel border border-border">
            <div>
              <div className="text-[11px] text-text-mute">当前套餐</div>
              <div className="text-[14px] font-semibold text-text flex items-center gap-2">
                <span>{PLAN_NAMES[catalog.currentPlan] ?? catalog.currentPlan}</span>
                {catalog.currentPlan !== "free" && (
                  <span className="text-[11.5px] font-normal text-brand bg-brand-soft px-2 py-0.5 rounded-full">
                    {catalog.planExpiresAt
                      ? `有效期至 ${catalog.planExpiresAt.slice(0, 10)}（剩余 ${Math.max(0, Math.ceil((new Date(catalog.planExpiresAt).getTime() - Date.now()) / 86_400_000))} 天）`
                      : "永久有效"}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {err && (
        <div className="px-4 py-3 rounded-xl bg-danger/10 border border-danger/30 text-danger text-[13px]">
          {err}
        </div>
      )}

      {catalog && !catalog.paymentEnabled && (
        <div className="px-4 py-3 rounded-xl bg-warn/10 border border-warn/30 text-warn text-[13px]">
          支付通道暂未开启或尚未完成配置，请联系站点管理员。
        </div>
      )}

      {/* 三档套餐对比卡 */}
      {loading && !catalog ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-[380px] rounded-2xl bg-panel border border-border animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
          {/* Free */}
          <div className="rounded-2xl bg-panel border border-border p-6 flex flex-col">
            <div className="flex items-center justify-between">
              <span className="text-[15px] font-semibold text-text">Free 免费版</span>
              {catalog?.currentPlan === "free" && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-bg border border-border text-text-mute">
                  当前使用
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-text-mute mt-1.5">
              适合新作者体验完整 AI 创作与大纲流程
            </p>
            <div className="mt-5 flex items-baseline gap-1">
              <span className="text-[32px] font-bold tracking-tight text-text">¥0</span>
              <span className="text-[12.5px] text-text-mute">/ 永久</span>
            </div>

            <ul className="mt-6 space-y-2.5 text-[12.5px] text-text-soft flex-1">
              <li className="flex items-start gap-2">
                <span className="text-success mt-0.5">✓</span>
                <span>每日 60 次 AI 总调用</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-success mt-0.5">✓</span>
                <span>每日润色 30 次 · 续写/改写 5 次 · 体检 10 次</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-success mt-0.5">✓</span>
                <span>每日工作台工具 20 次 · 起稿引导 5 次</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-success mt-0.5">✓</span>
                <span>每月 $1 AI 额度上限（全功能均可体验）</span>
              </li>
            </ul>

            <div className="mt-6 pt-4 border-t border-border-soft">
              <div className="w-full h-10 rounded-xl bg-bg text-text-mute text-[13px] font-medium grid place-items-center">
                注册即享
              </div>
            </div>
          </div>

          {/* Pro */}
          <div className="rounded-2xl bg-panel border-2 border-brand shadow-sm p-6 flex flex-col relative">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[15px] font-semibold text-text">Pro 专业版</span>
              <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-brand text-white font-medium">
                推荐
              </span>
            </div>
            <p className="text-[12.5px] text-text-mute mt-1.5">
              {proPlan?.description ?? "适合稳定日更的网文与小说创作者"}
            </p>

            {/* 周期切换 */}
            <div className="mt-4 inline-flex p-1 rounded-lg bg-bg border border-border-soft w-fit">
              {(
                [
                  { id: "month", label: "月付" },
                  { id: "quarter", label: "季付" },
                  { id: "year", label: "年付 · 省23%" },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setProCycle(c.id)}
                  className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors whitespace-nowrap ${
                    proCycle === c.id
                      ? "bg-panel text-brand shadow-xs"
                      : "text-text-mute hover:text-text"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            {proPlan && (
              <div className="mt-4 flex items-baseline gap-2">
                <span className="text-[32px] font-bold tracking-tight text-text tabular-nums">
                  ¥{(proPlan.amountFen / 100).toFixed(0)}
                </span>
                <span className="text-[12.5px] text-text-mute">
                  / {proPlan.cycleLabel}
                </span>
                {proPlan.originalAmountFen && (
                  <span className="text-[12px] text-text-mute line-through">
                    ¥{(proPlan.originalAmountFen / 100).toFixed(0)}
                  </span>
                )}
              </div>
            )}

            <ul className="mt-5 space-y-2.5 text-[12.5px] text-text-soft flex-1">
              {(proPlan?.features ?? []).map((f, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="text-brand mt-0.5">✓</span>
                  <span>{f}</span>
                </li>
              ))}
            </ul>

            <div className="mt-6 pt-4 border-t border-border-soft">
              <button
                type="button"
                disabled={!proPlan || !catalog?.paymentEnabled || creatingCode !== null}
                onClick={() => proPlan && void handleCheckout(proPlan.code)}
                className="w-full h-10 rounded-xl bg-brand text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity flex items-center justify-center gap-2"
              >
                {creatingCode === proPlan?.code
                  ? "正在生成支付宝二维码…"
                  : catalog?.currentPlan === "pro"
                    ? "支付宝扫码续费 Pro"
                    : "支付宝扫码开通 Pro"}
              </button>
            </div>
          </div>

          {/* Max */}
          <div className="rounded-2xl bg-panel border border-border p-6 flex flex-col">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[15px] font-semibold text-text">Max 旗舰版</span>
              {catalog?.currentPlan === "team" && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-brand-soft text-brand font-medium">
                  当前使用
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-text-mute mt-1.5">
              {teamPlan?.description ?? "适合多开长篇与高频深度 AI 创作（Pro 档 4–5 倍配额）"}
            </p>

            {/* 周期切换 */}
            <div className="mt-4 inline-flex p-1 rounded-lg bg-bg border border-border-soft w-fit">
              {(
                [
                  { id: "month", label: "月付" },
                  { id: "year", label: "年付 · 立省¥289" },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setTeamCycle(c.id)}
                  className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors whitespace-nowrap ${
                    teamCycle === c.id
                      ? "bg-panel text-brand shadow-xs"
                      : "text-text-mute hover:text-text"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            {teamPlan && (
              <div className="mt-4 flex items-baseline gap-2">
                <span className="text-[32px] font-bold tracking-tight text-text tabular-nums">
                  ¥{(teamPlan.amountFen / 100).toFixed(0)}
                </span>
                <span className="text-[12.5px] text-text-mute">
                  / {teamPlan.cycleLabel}
                </span>
                {teamPlan.originalAmountFen && (
                  <span className="text-[12px] text-text-mute line-through">
                    ¥{(teamPlan.originalAmountFen / 100).toFixed(0)}
                  </span>
                )}
              </div>
            )}

            <ul className="mt-5 space-y-2.5 text-[12.5px] text-text-soft flex-1">
              {(teamPlan?.features ?? []).map((f, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="text-success mt-0.5">✓</span>
                  <span>{f}</span>
                </li>
              ))}
            </ul>

            <div className="mt-6 pt-4 border-t border-border-soft">
              <button
                type="button"
                disabled={!teamPlan || !catalog?.paymentEnabled || creatingCode !== null}
                onClick={() => teamPlan && void handleCheckout(teamPlan.code)}
                className="w-full h-10 rounded-xl border border-brand text-brand bg-brand-soft/40 hover:bg-brand-soft text-[13px] font-medium disabled:opacity-50 transition-colors"
              >
                {creatingCode === teamPlan?.code
                  ? "正在生成支付宝二维码…"
                  : catalog?.currentPlan === "team"
                    ? "支付宝扫码续费 Max"
                    : "支付宝扫码开通 Max"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 真实生效配额对比表 */}
      <div className="rounded-2xl bg-panel border border-border overflow-hidden">
        <div className="px-5 py-4 border-b border-border-soft">
          <h2 className="text-[14px] font-semibold text-text">各档位 AI 配额明细</h2>
          <p className="text-[12px] text-text-mute mt-0.5">
            所有档位均开放全部写作、人物关系网、世界观设定、全书体检与多格式导出功能，核心差异在于每日/每月 AI 调用配额（按 UTC+8 自然日/月重置，失败或取消的任务不扣额）。
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="bg-bg/50 text-text-mute text-left">
                <th className="px-5 py-2.5 font-medium">配额维度</th>
                <th className="px-4 py-2.5 font-medium">Free 免费版</th>
                <th className="px-4 py-2.5 font-medium text-brand">Pro 专业版</th>
                <th className="px-5 py-2.5 font-medium">Max 旗舰版</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {(() => {
                const l = catalog?.planLimits;
                const fmt = (n: number | undefined, fallback: string) =>
                  n === undefined ? fallback : n === -1 ? "不限" : `${n.toLocaleString()} 次`;
                const fmtUsd = (u: number | undefined, fallback: string) =>
                  u === undefined ? fallback : `$${(u / 1_000_000).toFixed(0)}`;
                return [
                  ["每日 AI 总调用上限", fmt(l?.free.dailyTotal, "60 次"), fmt(l?.pro.dailyTotal, "700 次"), fmt(l?.team.dailyTotal, "3,000 次")],
                  ["每日润色", fmt(l?.free.dailyByCategory.polish, "30 次"), fmt(l?.pro.dailyByCategory.polish, "300 次"), fmt(l?.team.dailyByCategory.polish, "1,500 次")],
                  ["每日续写 / 改写 / 灵感", fmt(l?.free.dailyByCategory.infer, "5 次"), fmt(l?.pro.dailyByCategory.infer, "50 次"), fmt(l?.team.dailyByCategory.infer, "200 次")],
                  ["每日章节体检 / 全书分析", fmt(l?.free.dailyByCategory.analysis, "10 次"), fmt(l?.pro.dailyByCategory.analysis, "100 次"), fmt(l?.team.dailyByCategory.analysis, "400 次")],
                  ["每日工作台工具", fmt(l?.free.dailyByCategory.tools, "20 次"), fmt(l?.pro.dailyByCategory.tools, "200 次"), fmt(l?.team.dailyByCategory.tools, "1,000 次")],
                  ["每日新建起稿引导", fmt(l?.free.dailyByCategory.onboarding, "5 次"), fmt(l?.pro.dailyByCategory.onboarding, "50 次"), fmt(l?.team.dailyByCategory.onboarding, "200 次")],
                  ["每月 AI 成本上限", fmtUsd(l?.free.monthlyCostMicroUsd, "$1"), fmtUsd(l?.pro.monthlyCostMicroUsd, "$20"), fmtUsd(l?.team.monthlyCostMicroUsd, "$100")],
                ];
              })().map(([label, free, pro, max]) => (
                <tr key={label} className="border-t border-border-soft">
                  <td className="px-5 py-2.5 text-text">{label}</td>
                  <td className="px-4 py-2.5 text-text-soft">{free}</td>
                  <td className="px-4 py-2.5 font-medium text-brand">{pro}</td>
                  <td className="px-5 py-2.5 font-medium text-text">{max}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 我的订单记录 */}
      <div className="rounded-2xl bg-panel border border-border overflow-hidden">
        <div className="px-5 py-4 border-b border-border-soft flex items-center justify-between">
          <div>
            <h2 className="text-[14px] font-semibold text-text">我的订阅订单</h2>
            <p className="text-[12px] text-text-mute mt-0.5">
              最近 30 笔支付宝当面付订单记录
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="text-[12px] text-text-soft hover:text-brand px-2.5 py-1 rounded-md border border-border"
          >
            刷新
          </button>
        </div>

        {orders.length === 0 ? (
          <div className="py-10 text-center text-[13px] text-text-mute">
            暂无订单记录
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr className="bg-bg/50 text-text-mute text-left">
                  <th className="px-5 py-2.5 font-medium">订单号</th>
                  <th className="px-3 py-2.5 font-medium">套餐内容</th>
                  <th className="px-3 py-2.5 font-medium text-right">金额</th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="px-5 py-2.5 font-medium">创建时间</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => {
                  const st = ORDER_STATUS_META[o.status] ?? {
                    label: o.status,
                    cls: "bg-bg text-text-mute",
                  };
                  return (
                    <tr
                      key={o.id}
                      className="border-t border-border-soft hover:bg-bg/40"
                    >
                      <td className="px-5 py-3 font-mono text-[11.5px] text-text-soft whitespace-nowrap">
                        {o.outTradeNo}
                      </td>
                      <td className="px-3 py-3 text-text">{o.subject}</td>
                      <td className="px-3 py-3 text-right tabular-nums font-medium text-text whitespace-nowrap">
                        ¥{o.amountYuan}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] ${st.cls}`}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-text-mute whitespace-nowrap">
                        {new Date(o.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 支付宝扫码弹窗 */}
      {activeOrder && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs grid place-items-center p-4"
          onClick={() => setActiveOrder(null)}
        >
          <div
            className="w-full max-w-[380px] rounded-2xl bg-panel border border-border shadow-xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-text">
                  {activeOrder.status === "paid"
                    ? "支付成功！"
                    : "支付宝扫码支付"}
                </h3>
                <p className="text-[12px] text-text-mute mt-0.5">
                  {activeOrder.subject}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveOrder(null)}
                className="w-7 h-7 rounded-lg hover:bg-bg text-text-mute grid place-items-center"
                aria-label="关闭"
              >
                ✕
              </button>
            </div>

            {activeOrder.status === "paid" ? (
              <div className="py-6 text-center space-y-3">
                <div className="w-14 h-14 mx-auto rounded-full bg-success/15 text-success grid place-items-center text-[26px]">
                  ✓
                </div>
                <div className="text-[15px] font-semibold text-text">
                  会员权益已即时生效
                </div>
                <p className="text-[12.5px] text-text-mute">
                  实付 ¥{activeOrder.amountYuan}，配额已自动升级。
                </p>
                <button
                  type="button"
                  onClick={() => setActiveOrder(null)}
                  className="mt-2 px-6 h-9 rounded-xl bg-brand text-white text-[13px] font-medium"
                >
                  开始创作
                </button>
              </div>
            ) : activeOrder.status === "closed" || activeOrder.status === "failed" ? (
              <div className="py-6 text-center space-y-3">
                <div className="text-[14px] font-medium text-text">
                  该支付二维码已失效
                </div>
                <p className="text-[12px] text-text-mute">
                  请关闭弹窗后重新发起下单。
                </p>
                <button
                  type="button"
                  onClick={() => setActiveOrder(null)}
                  className="px-5 h-9 rounded-xl bg-bg border border-border text-[13px]"
                >
                  关闭
                </button>
              </div>
            ) : (
              <>
                <div className="text-center py-2">
                  <div className="text-[28px] font-bold text-text tabular-nums">
                    ¥{activeOrder.amountYuan}
                  </div>
                  <div className="text-[11.5px] text-text-mute mt-0.5">
                    请使用手机支付宝「扫一扫」完成付款
                  </div>
                </div>

                <div className="mx-auto w-[240px] h-[240px] rounded-xl bg-white p-2 border border-border grid place-items-center">
                  {qrDataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={qrDataUrl}
                      alt="支付宝支付二维码"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <span className="text-[12px] text-text-mute">二维码生成中…</span>
                  )}
                </div>

                <div className="flex items-center justify-between text-[11.5px] text-text-mute px-1">
                  <span>剩余有效时间 {fmtCountdown(remainingSec)}</span>
                  <span className="font-mono">{activeOrder.outTradeNo.slice(-8)}</span>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={checking}
                    onClick={() => void handleManualCheck()}
                    className="flex-1 h-9 rounded-xl bg-brand text-white text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50"
                  >
                    {checking ? "查询中…" : "我已完成支付"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveOrder(null)}
                    className="px-4 h-9 rounded-xl border border-border text-[12.5px] text-text-soft hover:bg-bg"
                  >
                    取消
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
