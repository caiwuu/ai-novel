"use client";

import { useCallback, useEffect, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import type { OpsFetcher } from "./types";

interface MaskedAlipayConfig {
  enabled: boolean;
  configured: boolean;
  appId: string;
  hasPrivateKey: boolean;
  privateKeyPreview: string;
  hasPublicKey: boolean;
  publicKeyPreview: string;
  sandbox: boolean;
  notifyUrl: string;
  qrTtlSec: number;
}

interface BillingOverviewResp {
  kpis: {
    totalRevenueFen: number;
    totalPaidOrders: number;
    todayRevenueFen: number;
    todayPaidOrders: number;
    monthRevenueFen: number;
    monthPaidOrders: number;
    pendingOrders: number;
    payingUsers: number;
    conversionRate: number;
  };
  alipay: MaskedAlipayConfig;
}

interface AdminOrderRow {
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
  tradeNo: string | null;
  buyerLogonId: string | null;
  paidAt: string | null;
  expiresAt: string;
  createdAt: string;
  userEmail: string;
  userDisplayName: string | null;
  userPlan: string;
}

interface AdminOrdersResp {
  total: number;
  items: AdminOrderRow[];
}

function yuan(fen: number): string {
  return `¥${(fen / 100).toFixed(2)}`;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  pending: { label: "待支付", cls: "bg-warn/15 text-warn" },
  paid: { label: "已支付", cls: "bg-success/15 text-success" },
  closed: { label: "已关闭", cls: "bg-bg text-text-mute border border-border-soft" },
  failed: { label: "失败", cls: "bg-danger/15 text-danger" },
};

export function BillingPanel({ opsFetch }: { opsFetch: OpsFetcher }) {
  const [overview, setOverview] = useState<BillingOverviewResp | null>(null);
  const [orders, setOrders] = useState<AdminOrdersResp | null>(null);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState("all");
  const [q, setQ] = useState("");
  const [syncingNo, setSyncingNo] = useState<string | null>(null);

  // Alipay 表单状态
  const [enabled, setEnabled] = useState(true);
  const [sandbox, setSandbox] = useState(false);
  const [appId, setAppId] = useState("");
  const [appPrivateKey, setAppPrivateKey] = useState("");
  const [alipayPublicKey, setAlipayPublicKey] = useState("");
  const [notifyUrl, setNotifyUrl] = useState("");
  const [qrTtlSec, setQrTtlSec] = useState("300");

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(
    null,
  );

  const loadOverview = useCallback(async () => {
    const ov = await opsFetch<BillingOverviewResp>("/billing/overview");
    setOverview(ov);
    setEnabled(ov.alipay.enabled);
    setSandbox(ov.alipay.sandbox);
    setAppId(ov.alipay.appId);
    setNotifyUrl(ov.alipay.notifyUrl);
    setQrTtlSec(String(ov.alipay.qrTtlSec || 300));
  }, [opsFetch]);

  const loadOrders = useCallback(async () => {
    const qs = new URLSearchParams();
    if (statusFilter !== "all") qs.set("status", statusFilter);
    if (q.trim()) qs.set("q", q.trim());
    const data = await opsFetch<AdminOrdersResp>(`/billing/orders?${qs.toString()}`);
    setOrders(data);
  }, [opsFetch, statusFilter, q]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([loadOverview(), loadOrders()]);
    } finally {
      setLoading(false);
    }
  }, [loadOverview, loadOrders]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveAlipay = async () => {
    setSaving(true);
    setMsg(null);
    try {
      await opsFetch("/billing/alipay", {
        method: "PATCH",
        body: {
          enabled,
          sandbox,
          appId: appId.trim(),
          appPrivateKey: appPrivateKey.trim() || undefined,
          alipayPublicKey: alipayPublicKey.trim() || undefined,
          notifyUrl: notifyUrl.trim(),
          qrTtlSec: Number(qrTtlSec) || 300,
        },
      });
      setAppPrivateKey("");
      setAlipayPublicKey("");
      setMsg({ tone: "ok", text: "支付宝当面付配置已保存并立即生效" });
      await loadOverview();
    } catch (e) {
      setMsg({
        tone: "err",
        text: e instanceof Error ? e.message : "保存配置失败",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestGateway = async () => {
    setTesting(true);
    setMsg(null);
    try {
      const res = await opsFetch<{ ok: boolean; message: string }>(
        "/billing/alipay/test",
        { method: "POST" },
      );
      setMsg({ tone: res.ok ? "ok" : "err", text: res.message });
    } catch (e) {
      setMsg({
        tone: "err",
        text: e instanceof Error ? e.message : "连通性测试失败",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSyncOrder = async (outTradeNo: string) => {
    setSyncingNo(outTradeNo);
    try {
      await opsFetch(`/billing/orders/${encodeURIComponent(outTradeNo)}/sync`, {
        method: "POST",
      });
      await Promise.all([loadOverview(), loadOrders()]);
    } finally {
      setSyncingNo(null);
    }
  };

  const k = overview?.kpis;

  return (
    <div className="space-y-6">
      {/* 营收 KPI */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-panel border border-border">
          <div className="text-[12px] text-text-mute">累计总营收</div>
          <div className="text-[22px] font-semibold text-text mt-1 tabular-nums">
            {k ? yuan(k.totalRevenueFen) : "—"}
          </div>
          <div className="text-[11.5px] text-text-mute mt-1">
            累计成交 {k?.totalPaidOrders ?? 0} 笔
          </div>
        </div>
        <div className="p-4 rounded-xl bg-panel border border-border">
          <div className="text-[12px] text-text-mute">本月营收</div>
          <div className="text-[22px] font-semibold text-brand mt-1 tabular-nums">
            {k ? yuan(k.monthRevenueFen) : "—"}
          </div>
          <div className="text-[11.5px] text-text-mute mt-1">
            本月成交 {k?.monthPaidOrders ?? 0} 笔
          </div>
        </div>
        <div className="p-4 rounded-xl bg-panel border border-border">
          <div className="text-[12px] text-text-mute">今日营收</div>
          <div className="text-[22px] font-semibold text-success mt-1 tabular-nums">
            {k ? yuan(k.todayRevenueFen) : "—"}
          </div>
          <div className="text-[11.5px] text-text-mute mt-1">
            今日 {k?.todayPaidOrders ?? 0} 笔 · 待付 {k?.pendingOrders ?? 0} 笔
          </div>
        </div>
        <div className="p-4 rounded-xl bg-panel border border-border">
          <div className="text-[12px] text-text-mute">付费转化率</div>
          <div className="text-[22px] font-semibold text-text mt-1 tabular-nums">
            {k ? `${k.conversionRate}%` : "—"}
          </div>
          <div className="text-[11.5px] text-text-mute mt-1">
            付费用户 {k?.payingUsers ?? 0} 人
          </div>
        </div>
      </div>

      {/* 支付宝当面付配置 */}
      <div className="rounded-xl bg-panel border border-border p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14.5px] font-semibold text-text flex items-center gap-2">
              <span>支付宝当面付（扫码支付）配置</span>
              {overview?.alipay.configured ? (
                <span className="text-[11px] font-normal px-2 py-0.5 rounded-full bg-success/15 text-success">
                  已就绪
                </span>
              ) : (
                <span className="text-[11px] font-normal px-2 py-0.5 rounded-full bg-warn/15 text-warn">
                  未就绪
                </span>
              )}
            </h2>
            <p className="text-[12px] text-text-mute mt-0.5">
              配置持久化于数据库，保存后立即热生效，无需重启服务。私钥与公钥留空保存将保留现有密钥。
            </p>
          </div>
          <button
            type="button"
            disabled={testing || !overview?.alipay.configured}
            onClick={() => void handleTestGateway()}
            className="h-8 px-3 rounded-lg border border-border bg-bg hover:border-brand text-[12px] text-text-soft hover:text-brand disabled:opacity-50"
          >
            {testing ? "测试中…" : "测试网关连通性"}
          </button>
        </div>

        {msg && (
          <div
            className={`px-3.5 py-2.5 rounded-lg text-[12.5px] border ${
              msg.tone === "ok"
                ? "bg-success/10 border-success/30 text-success"
                : "bg-danger/10 border-danger/30 text-danger"
            }`}
          >
            {msg.text}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="space-y-1.5">
            <span className="text-[12px] font-medium text-text-soft">
              应用 AppID
            </span>
            <input
              type="text"
              value={appId}
              onChange={(e) => setAppId(e.target.value)}
              placeholder="例如 2021004158688284"
              className="w-full h-9 px-3 rounded-lg bg-bg border border-border text-[12.5px] font-mono text-text focus:outline-none focus:border-brand"
            />
          </label>

          <label className="space-y-1.5">
            <span className="text-[12px] font-medium text-text-soft">
              异步通知回调地址（notify_url）
            </span>
            <input
              type="text"
              value={notifyUrl}
              onChange={(e) => setNotifyUrl(e.target.value)}
              placeholder="https://ainovel.aizhp.site/api/v1/billing/alipay/notify"
              className="w-full h-9 px-3 rounded-lg bg-bg border border-border text-[12.5px] font-mono text-text focus:outline-none focus:border-brand"
            />
          </label>

          <label className="space-y-1.5">
            <span className="text-[12px] font-medium text-text-soft flex items-center justify-between">
              <span>应用私钥（RSA2 / 裸 Base64 或 PEM）</span>
              {overview?.alipay.hasPrivateKey && (
                <span className="text-[11px] text-success font-normal font-mono">
                  已存: {overview.alipay.privateKeyPreview}
                </span>
              )}
            </span>
            <textarea
              rows={3}
              value={appPrivateKey}
              onChange={(e) => setAppPrivateKey(e.target.value)}
              placeholder="留空则保留当前已存私钥；填入新私钥将覆盖并立即校验格式"
              className="w-full p-2.5 rounded-lg bg-bg border border-border text-[11.5px] font-mono text-text focus:outline-none focus:border-brand resize-y"
            />
          </label>

          <label className="space-y-1.5">
            <span className="text-[12px] font-medium text-text-soft flex items-center justify-between">
              <span>支付宝公钥（非应用公钥）</span>
              {overview?.alipay.hasPublicKey && (
                <span className="text-[11px] text-success font-normal font-mono">
                  已存: {overview.alipay.publicKeyPreview}
                </span>
              )}
            </span>
            <textarea
              rows={3}
              value={alipayPublicKey}
              onChange={(e) => setAlipayPublicKey(e.target.value)}
              placeholder="留空则保留当前已存支付宝公钥"
              className="w-full p-2.5 rounded-lg bg-bg border border-border text-[11.5px] font-mono text-text focus:outline-none focus:border-brand resize-y"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-border-soft">
          <div className="flex flex-wrap items-center gap-5">
            <label className="inline-flex items-center gap-2 text-[12.5px] text-text cursor-pointer">
              <Checkbox checked={enabled} onChange={setEnabled} />
              <span>启用前台支付入口</span>
            </label>
            <label className="inline-flex items-center gap-2 text-[12.5px] text-text cursor-pointer">
              <Checkbox checked={sandbox} onChange={setSandbox} />
              <span>沙箱测试环境（Sandbox）</span>
            </label>
            <div className="flex items-center gap-2 text-[12px] text-text-soft">
              <span>二维码有效期</span>
              <input
                type="number"
                min={60}
                max={1800}
                value={qrTtlSec}
                onChange={(e) => setQrTtlSec(e.target.value)}
                className="w-20 h-8 px-2 rounded-lg bg-bg border border-border text-[12px] tabular-nums text-text"
              />
              <span className="text-text-mute">秒</span>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveAlipay()}
            className="h-9 px-5 rounded-lg bg-brand text-white text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50"
          >
            {saving ? "保存中…" : "保存支付配置"}
          </button>
        </div>
      </div>

      {/* 套餐定价与配额设置 */}
      <PlansAndQuotasEditor opsFetch={opsFetch} />

      {/* 全站订单流水 */}
      <div className="rounded-xl bg-panel border border-border overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border-soft flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-text">
              全站订单流水
              {orders ? (
                <span className="ml-2 text-[12px] font-normal text-text-mute">
                  共 {orders.total} 笔
                </span>
              ) : null}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void loadOrders();
              }}
              placeholder="搜订单号 / 支付宝单号 / 邮箱"
              className="h-8 w-[220px] px-3 rounded-lg bg-bg border border-border text-[12px] text-text focus:outline-none focus:border-brand"
            />
            <Select
              value={statusFilter}
              onChange={setStatusFilter}
              size="sm"
              className="w-[110px]"
              options={[
                { value: "all", label: "全部状态" },
                { value: "paid", label: "已支付" },
                { value: "pending", label: "待支付" },
                { value: "closed", label: "已关闭" },
                { value: "failed", label: "失败" },
              ]}
            />
            <button
              type="button"
              onClick={() => void loadOrders()}
              className="h-8 px-3 rounded-lg border border-border bg-bg text-[12px] text-text-soft hover:text-brand"
            >
              查询
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="bg-bg/50 text-text-mute text-left">
                <th className="px-5 py-2.5 font-medium">订单号 / 支付宝单号</th>
                <th className="px-3 py-2.5 font-medium">用户</th>
                <th className="px-3 py-2.5 font-medium">套餐</th>
                <th className="px-3 py-2.5 font-medium text-right">金额</th>
                <th className="px-3 py-2.5 font-medium">状态</th>
                <th className="px-3 py-2.5 font-medium">时间</th>
                <th className="px-5 py-2.5 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading && !orders ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-text-mute">
                    加载中…
                  </td>
                </tr>
              ) : !orders || orders.items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-text-mute">
                    暂无订单流水
                  </td>
                </tr>
              ) : (
                orders.items.map((o) => {
                  const st = STATUS_BADGE[o.status] ?? {
                    label: o.status,
                    cls: "bg-bg text-text-mute",
                  };
                  return (
                    <tr
                      key={o.id}
                      className="border-t border-border-soft hover:bg-bg/40"
                    >
                      <td className="px-5 py-2.5">
                        <div className="font-mono text-[11.5px] text-text">
                          {o.outTradeNo}
                        </div>
                        {o.tradeNo && (
                          <div className="font-mono text-[10.5px] text-text-mute">
                            支付宝: {o.tradeNo}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-text-soft max-w-[180px] truncate">
                        {o.userEmail}
                      </td>
                      <td className="px-3 py-2.5 text-text">{o.subject}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-medium text-text">
                        ¥{o.amountYuan}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10.5px] ${st.cls}`}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-text-mute whitespace-nowrap">
                        {new Date(o.paidAt ?? o.createdAt).toLocaleString()}
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        {o.status === "pending" ? (
                          <button
                            type="button"
                            disabled={syncingNo === o.outTradeNo}
                            onClick={() => void handleSyncOrder(o.outTradeNo)}
                            className="px-2.5 h-7 rounded-md border border-border bg-bg text-[11px] text-text-soft hover:text-brand hover:border-brand disabled:opacity-50"
                          >
                            {syncingNo === o.outTradeNo ? "查单中…" : "同步查单"}
                          </button>
                        ) : (
                          <span className="text-text-mute text-[11px]">—</span>
                        )}
                      </td>
                    </tr>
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
// 套餐定价与配额上限动态配置
// =============================================================================

interface EditablePlanItem {
  code: string;
  targetPlan: "pro" | "team";
  name: string;
  durationDays: number;
  amountFen: number;
  originalAmountFen?: number;
  badge?: string;
  description: string;
  enabled?: boolean;
}

interface PlanLimitsShape {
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

interface AdminPlansResp {
  plans: EditablePlanItem[];
  planLimits: Record<"free" | "pro" | "team", PlanLimitsShape>;
}

function PlansAndQuotasEditor({ opsFetch }: { opsFetch: OpsFetcher }) {
  const [plans, setPlans] = useState<EditablePlanItem[]>([]);
  const [limits, setLimits] = useState<Record<"free" | "pro" | "team", PlanLimitsShape> | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await opsFetch<AdminPlansResp>("/billing/plans");
      setPlans(data.plans);
      setLimits(data.planLimits);
    } finally {
      setLoading(false);
    }
  }, [opsFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const updatePlan = (code: string, patch: Partial<EditablePlanItem>) => {
    setPlans((prev) => prev.map((p) => (p.code === code ? { ...p, ...patch } : p)));
  };

  const updateLimit = (
    tier: "free" | "pro" | "team",
    field: "dailyTotal" | "monthlyCostUsd" | keyof PlanLimitsShape["dailyByCategory"],
    val: number,
  ) => {
    setLimits((prev) => {
      if (!prev) return prev;
      const cur = prev[tier];
      if (field === "dailyTotal") {
        return { ...prev, [tier]: { ...cur, dailyTotal: val } };
      }
      if (field === "monthlyCostUsd") {
        return {
          ...prev,
          [tier]: { ...cur, monthlyCostMicroUsd: Math.round(val * 1_000_000) },
        };
      }
      return {
        ...prev,
        [tier]: {
          ...cur,
          dailyByCategory: { ...cur.dailyByCategory, [field]: val },
        },
      };
    });
  };

  const handleSave = async () => {
    if (!limits) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await opsFetch<AdminPlansResp>("/billing/plans", {
        method: "PATCH",
        body: {
          plans: plans.map((p) => ({
            code: p.code,
            name: p.name,
            amountFen: p.amountFen,
            originalAmountFen: p.originalAmountFen ?? null,
            durationDays: p.durationDays,
            badge: p.badge ?? "",
            description: p.description,
            enabled: p.enabled !== false,
          })),
          planLimits: limits,
        },
      });
      setPlans(res.plans);
      setLimits(res.planLimits);
      setMsg({ tone: "ok", text: "套餐定价与配额上限已保存并立即热生效（前台 /pricing 与后端配额校验已同步）" });
    } catch (e) {
      setMsg({
        tone: "err",
        text: e instanceof Error ? e.message : "保存套餐配置失败",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl bg-panel border border-border p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14.5px] font-semibold text-text">
            套餐定价与配额上限设置
          </h2>
          <p className="text-[12px] text-text-mute mt-0.5">
            在此调整各档位价格、有效天数、上下架状态及每日/每月 AI 配额，保存后立即在前台与后端校验热生效。
          </p>
        </div>
        <button
          type="button"
          disabled={saving || loading}
          onClick={() => void handleSave()}
          className="h-9 px-5 rounded-lg bg-brand text-white text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50"
        >
          {saving ? "保存中…" : "保存套餐与配额"}
        </button>
      </div>

      {msg && (
        <div
          className={`px-3.5 py-2.5 rounded-lg text-[12.5px] border ${
            msg.tone === "ok"
              ? "bg-success/10 border-success/30 text-success"
              : "bg-danger/10 border-danger/30 text-danger"
          }`}
        >
          {msg.text}
        </div>
      )}

      {loading || !limits ? (
        <div className="py-8 text-center text-[12.5px] text-text-mute">加载套餐配置中…</div>
      ) : (
        <>
          {/* 1. 订阅商品定价表 */}
          <div className="space-y-2">
            <div className="text-[12.5px] font-medium text-text-soft">
              订阅商品定价（支付宝当面付）
            </div>
            <div className="overflow-x-auto border border-border-soft rounded-lg">
              <table className="w-full text-[12px]">
                <thead>
                  <tr className="bg-bg/50 text-text-mute text-left">
                    <th className="px-3 py-2 font-medium">上架</th>
                    <th className="px-3 py-2 font-medium">商品名称</th>
                    <th className="px-3 py-2 font-medium">售价（元）</th>
                    <th className="px-3 py-2 font-medium">划线原价（元）</th>
                    <th className="px-3 py-2 font-medium">有效天数</th>
                    <th className="px-3 py-2 font-medium">角标</th>
                  </tr>
                </thead>
                <tbody>
                  {plans.map((p) => (
                    <tr key={p.code} className="border-t border-border-soft">
                      <td className="px-3 py-2">
                        <Checkbox
                          checked={p.enabled !== false}
                          onChange={(checked) => updatePlan(p.code, { enabled: checked })}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          value={p.name}
                          onChange={(e) => updatePlan(p.code, { name: e.target.value })}
                          className="h-8 w-[170px] px-2.5 rounded-md bg-bg border border-border text-[12px] text-text"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={(p.amountFen / 100).toFixed(2)}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v) && v >= 0.01) {
                              updatePlan(p.code, { amountFen: Math.round(v * 100) });
                            }
                          }}
                          className="h-8 w-[90px] px-2 rounded-md bg-bg border border-border text-[12px] tabular-nums text-text"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          placeholder="留空不显示"
                          value={
                            p.originalAmountFen != null
                              ? (p.originalAmountFen / 100).toFixed(2)
                              : ""
                          }
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            if (!raw) {
                              updatePlan(p.code, { originalAmountFen: undefined });
                              return;
                            }
                            const v = Number(raw);
                            if (Number.isFinite(v) && v > 0) {
                              updatePlan(p.code, {
                                originalAmountFen: Math.round(v * 100),
                              });
                            }
                          }}
                          className="h-8 w-[96px] px-2 rounded-md bg-bg border border-border text-[12px] tabular-nums text-text"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          min="1"
                          max="3650"
                          value={p.durationDays}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v) && v >= 1) {
                              updatePlan(p.code, { durationDays: Math.round(v) });
                            }
                          }}
                          className="h-8 w-[76px] px-2 rounded-md bg-bg border border-border text-[12px] tabular-nums text-text"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          value={p.badge ?? ""}
                          placeholder="如 省 ¥8"
                          onChange={(e) => updatePlan(p.code, { badge: e.target.value })}
                          className="h-8 w-[120px] px-2 rounded-md bg-bg border border-border text-[12px] text-text"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 2. 三档 AI 配额上限表 */}
          <div className="space-y-2">
            <div className="text-[12.5px] font-medium text-text-soft">
              各档位 AI 配额上限（每日调用次 / 每月成本上限 $）
            </div>
            <div className="overflow-x-auto border border-border-soft rounded-lg">
              <table className="w-full text-[12px]">
                <thead>
                  <tr className="bg-bg/50 text-text-mute text-left">
                    <th className="px-3 py-2 font-medium">档位</th>
                    <th className="px-2 py-2 font-medium">日总上限</th>
                    <th className="px-2 py-2 font-medium">润色</th>
                    <th className="px-2 py-2 font-medium">续写/改写</th>
                    <th className="px-2 py-2 font-medium">体检/分析</th>
                    <th className="px-2 py-2 font-medium">工具</th>
                    <th className="px-2 py-2 font-medium">起稿</th>
                    <th className="px-3 py-2 font-medium">月额度 ($)</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      { key: "free", label: "Free 免费版", cls: "text-text-soft" },
                      { key: "pro", label: "Pro 专业版", cls: "text-brand" },
                      { key: "team", label: "Max 旗舰版", cls: "text-warn" },
                    ] as const
                  ).map((row) => {
                    const l = limits[row.key];
                    return (
                      <tr key={row.key} className="border-t border-border-soft">
                        <td className={`px-3 py-2 font-medium whitespace-nowrap ${row.cls}`}>
                          {row.label}
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min="1"
                            value={l.dailyTotal}
                            onChange={(e) =>
                              updateLimit(row.key, "dailyTotal", Number(e.target.value) || 0)
                            }
                            className="h-8 w-[76px] px-2 rounded-md bg-bg border border-border tabular-nums text-text"
                          />
                        </td>
                        {(["polish", "infer", "analysis", "tools", "onboarding"] as const).map(
                          (cat) => (
                            <td key={cat} className="px-2 py-2">
                              <input
                                type="number"
                                min="-1"
                                value={l.dailyByCategory[cat]}
                                onChange={(e) =>
                                  updateLimit(row.key, cat, Number(e.target.value) || 0)
                                }
                                className="h-8 w-[68px] px-2 rounded-md bg-bg border border-border tabular-nums text-text"
                              />
                            </td>
                          ),
                        )}
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="1"
                            step="1"
                            value={Math.round(l.monthlyCostMicroUsd / 1_000_000)}
                            onChange={(e) =>
                              updateLimit(
                                row.key,
                                "monthlyCostUsd",
                                Number(e.target.value) || 1,
                              )
                            }
                            className="h-8 w-[76px] px-2 rounded-md bg-bg border border-border tabular-nums text-text"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
