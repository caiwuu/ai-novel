import * as crypto from "node:crypto";
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ulid } from "ulid";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import {
  QuotaService,
  type Plan,
  type PlanLimits,
} from "../quota/quota.service";
import { AlipayService } from "./alipay.service";

const BILLING_PLANS_CONFIG_KEY = "billing_plans";

export interface PlanProduct {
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
  enabled?: boolean;
}

export const PLAN_CATALOG: PlanProduct[] = [
  {
    code: "pro_month",
    targetPlan: "pro",
    name: "Pro 专业版 · 月付",
    billingCycle: "month",
    cycleLabel: "30 天",
    durationDays: 30,
    amountFen: 2900,
    description: "适合稳定日更的创作者（Free 档 10 倍 AI 配额）",
    features: [
      "每日 700 次 AI 总调用（Free 版 60 次/日）",
      "每日润色 300 次 · 续写/改写 50 次 · 体检 100 次",
      "每日工作台工具 200 次 · 起稿引导 50 次",
      "每月 $20 AI 额度上限（按 UTC+8 自然日/月重置）",
    ],
  },
  {
    code: "pro_quarter",
    targetPlan: "pro",
    name: "Pro 专业版 · 季付",
    billingCycle: "quarter",
    cycleLabel: "90 天",
    durationDays: 90,
    amountFen: 7900,
    originalAmountFen: 8700,
    badge: "省 ¥8",
    description: "连续更新一个季度的优选方案（Free 档 10 倍 AI 配额）",
    features: [
      "每日 700 次 AI 总调用 · 每月 $20 AI 额度上限",
      "每日润色 300 次 · 续写/改写 50 次 · 体检 100 次",
      "折合 ¥26.3 / 月，比月付省 ¥8",
      "支持叠加续费，剩余有效天数自动顺延",
    ],
  },
  {
    code: "pro_year",
    targetPlan: "pro",
    name: "Pro 专业版 · 年付",
    billingCycle: "year",
    cycleLabel: "365 天",
    durationDays: 365,
    amountFen: 26900,
    originalAmountFen: 34800,
    badge: "最划算 · 省 23%",
    description: "长篇连载作者的高性价比年度方案（Free 档 10 倍 AI 配额）",
    features: [
      "每日 700 次 AI 总调用 · 每月 $20 AI 额度上限",
      "每日润色 300 次 · 续写/改写 50 次 · 体检 100 次",
      "折合 ¥22.4 / 月，全年立省 ¥79",
      "支持叠加续费，剩余有效天数自动顺延",
    ],
  },
  {
    code: "team_month",
    targetPlan: "team",
    name: "Max 旗舰版 · 月付",
    billingCycle: "month",
    cycleLabel: "30 天",
    durationDays: 30,
    amountFen: 9900,
    description: "适合多开长篇与高频深度 AI 创作（Pro 档 4–5 倍配额）",
    features: [
      "每日 3,000 次 AI 总调用（Free 版 50 倍）",
      "每日润色 1,500 次 · 续写/改写 200 次 · 体检 400 次",
      "每日工作台工具 1,000 次 · 起稿引导 200 次",
      "每月 $100 超大 AI 额度上限（失败/取消任务不扣额）",
    ],
  },
  {
    code: "team_year",
    targetPlan: "team",
    name: "Max 旗舰版 · 年付",
    billingCycle: "year",
    cycleLabel: "365 天",
    durationDays: 365,
    amountFen: 89900,
    originalAmountFen: 118800,
    badge: "立省 ¥289",
    description: "全职与重度长篇作家的年度高配额方案",
    features: [
      "每日 3,000 次 AI 总调用 · 每月 $100 AI 额度上限",
      "每日润色 1,500 次 · 续写/改写 200 次 · 体检 400 次",
      "折合 ¥74.9 / 月，全年立省 ¥289",
      "支持叠加续费，剩余有效天数自动顺延",
    ],
  },
];

const PLAN_MAP = new Map(PLAN_CATALOG.map((p) => [p.code, p]));
const PLAN_RANK: Record<string, number> = { free: 0, pro: 1, team: 2 };

function genOutTradeNo(): string {
  const bj = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const ts = bj
    .toISOString()
    .replace(/[-:T.Z]/g, "")
    .slice(0, 14);
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `AN${ts}${rand}`;
}

function fenToYuan(fen: number): string {
  return (fen / 100).toFixed(2);
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger("BillingService");
  private catalogCache: { data: PlanProduct[]; loadedAt: number } | null = null;
  private readonly CACHE_TTL_MS = 15_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly alipay: AlipayService,
    private readonly quota: QuotaService,
  ) {}

  /** 读取动态套餐目录（SiteConfig 覆盖默认 PLAN_CATALOG，15s 缓存） */
  async getCatalogProducts(): Promise<PlanProduct[]> {
    if (this.catalogCache && Date.now() - this.catalogCache.loadedAt < this.CACHE_TTL_MS) {
      return this.catalogCache.data;
    }
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: BILLING_PLANS_CONFIG_KEY },
    });
    const stored =
      row && row.value && typeof row.value === "object"
        ? (row.value as Record<
            string,
            Partial<
              Pick<
                PlanProduct,
                | "name"
                | "amountFen"
                | "originalAmountFen"
                | "durationDays"
                | "badge"
                | "description"
                | "enabled"
              >
            >
          >)
        : {};

    const products = PLAN_CATALOG.map((base) => {
      const ov = stored[base.code] ?? {};
      const durationDays =
        typeof ov.durationDays === "number" && ov.durationDays >= 1
          ? Math.round(ov.durationDays)
          : base.durationDays;
      return {
        ...base,
        name: typeof ov.name === "string" && ov.name.trim() ? ov.name.trim() : base.name,
        amountFen:
          typeof ov.amountFen === "number" && ov.amountFen >= 1
            ? Math.round(ov.amountFen)
            : base.amountFen,
        originalAmountFen:
          ov.originalAmountFen === null
            ? undefined
            : typeof ov.originalAmountFen === "number" && ov.originalAmountFen >= 1
              ? Math.round(ov.originalAmountFen)
              : base.originalAmountFen,
        durationDays,
        cycleLabel: `${durationDays} 天`,
        badge:
          typeof ov.badge === "string"
            ? ov.badge.trim() || undefined
            : base.badge,
        description:
          typeof ov.description === "string" && ov.description.trim()
            ? ov.description.trim()
            : base.description,
        enabled: typeof ov.enabled === "boolean" ? ov.enabled : true,
      };
    });

    this.catalogCache = { data: products, loadedAt: Date.now() };
    return products;
  }

  async getAdminPlansAndQuotas() {
    const [plans, planLimits] = await Promise.all([
      this.getCatalogProducts(),
      this.quota.getAllPlanLimits(),
    ]);
    return { plans, planLimits };
  }

  async saveAdminPlansAndQuotas(input: {
    plans?: Array<{
      code: string;
      name?: string;
      amountFen?: number;
      originalAmountFen?: number | null;
      durationDays?: number;
      badge?: string;
      description?: string;
      enabled?: boolean;
    }>;
    planLimits?: Partial<Record<Plan, Partial<PlanLimits>>>;
  }) {
    if (Array.isArray(input.plans) && input.plans.length > 0) {
      const current = await this.getCatalogProducts();
      const map: Record<string, Record<string, unknown>> = {};
      for (const p of current) {
        map[p.code] = {
          name: p.name,
          amountFen: p.amountFen,
          originalAmountFen: p.originalAmountFen ?? null,
          durationDays: p.durationDays,
          badge: p.badge ?? "",
          description: p.description,
          enabled: p.enabled !== false,
        };
      }
      for (const patch of input.plans) {
        if (!PLAN_MAP.has(patch.code)) continue;
        const cur = map[patch.code] ?? {};
        if (typeof patch.name === "string" && patch.name.trim()) {
          cur.name = patch.name.trim();
        }
        if (typeof patch.amountFen === "number" && Number.isFinite(patch.amountFen) && patch.amountFen >= 1) {
          cur.amountFen = Math.round(patch.amountFen);
        }
        if (patch.originalAmountFen === null) {
          cur.originalAmountFen = null;
        } else if (
          typeof patch.originalAmountFen === "number" &&
          Number.isFinite(patch.originalAmountFen) &&
          patch.originalAmountFen >= 1
        ) {
          cur.originalAmountFen = Math.round(patch.originalAmountFen);
        }
        if (
          typeof patch.durationDays === "number" &&
          Number.isFinite(patch.durationDays) &&
          patch.durationDays >= 1
        ) {
          cur.durationDays = Math.min(3650, Math.round(patch.durationDays));
        }
        if (typeof patch.badge === "string") {
          cur.badge = patch.badge.trim();
        }
        if (typeof patch.description === "string" && patch.description.trim()) {
          cur.description = patch.description.trim();
        }
        if (typeof patch.enabled === "boolean") {
          cur.enabled = patch.enabled;
        }
        map[patch.code] = cur;
      }

      await this.prisma.siteConfig.upsert({
        where: { key: BILLING_PLANS_CONFIG_KEY },
        update: { value: map as unknown as Prisma.InputJsonValue },
        create: {
          key: BILLING_PLANS_CONFIG_KEY,
          value: map as unknown as Prisma.InputJsonValue,
        },
      });
      this.catalogCache = null;
    }

    if (input.planLimits && typeof input.planLimits === "object") {
      await this.quota.savePlanLimits(input.planLimits);
    }

    return this.getAdminPlansAndQuotas();
  }

  async getPublicCatalog(userId: string) {
    const [configured, cfg, user, allPlans, planLimits] = await Promise.all([
      this.alipay.isConfigured(),
      this.alipay.getConfig(),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { plan: true, planExpiresAt: true },
      }),
      this.getCatalogProducts(),
      this.quota.getAllPlanLimits(),
    ]);

    const now = Date.now();
    const rawPlan = user?.plan ?? "free";
    const expired =
      rawPlan !== "free" &&
      user?.planExpiresAt &&
      user.planExpiresAt.getTime() < now;
    const effectivePlan = expired ? "free" : rawPlan;

    return {
      paymentEnabled: cfg.enabled && configured,
      sandbox: cfg.sandbox,
      currentPlan: effectivePlan,
      planExpiresAt:
        effectivePlan !== "free" && user?.planExpiresAt
          ? user.planExpiresAt.toISOString()
          : null,
      plans: allPlans.filter((p) => p.enabled !== false),
      planLimits,
    };
  }

  async createOrder(userId: string, planCode: string) {
    const products = await this.getCatalogProducts();
    const product = products.find((p) => p.code === planCode && p.enabled !== false);
    if (!product) {
      throw new BadRequestException({
        code: "INVALID_PLAN",
        message: "无效或已下架的会员套餐选项",
      });
    }

    const configured = await this.alipay.isConfigured();
    if (!configured) {
      throw new ServiceUnavailableException({
        code: "PAYMENT_NOT_CONFIGURED",
        message: "支付服务暂未开启，请联系管理员",
      });
    }

    const cfg = await this.alipay.getConfig();
    const ttlSec = cfg.qrTtlSec || 300;
    const outTradeNo = genOutTradeNo();
    const subject = `AI小说工坊 ${product.name}`;
    const expiresAt = new Date(Date.now() + ttlSec * 1000);

    // 先落 pending 订单
    const order = await this.prisma.paymentOrder.create({
      data: {
        id: ulid(),
        outTradeNo,
        userId,
        planCode: product.code,
        targetPlan: product.targetPlan,
        durationDays: product.durationDays,
        subject,
        amountFen: product.amountFen,
        provider: "alipay_f2f",
        status: "pending",
        expiresAt,
      },
    });

    try {
      const resp = await this.alipay.precreate({
        outTradeNo,
        totalAmountYuan: fenToYuan(product.amountFen),
        subject,
        timeoutMinutes: Math.max(1, Math.ceil(ttlSec / 60)),
      });

      if (resp.code !== "10000" || !resp.qrCode) {
        await this.prisma.paymentOrder.update({
          where: { id: order.id },
          data: { status: "failed" },
        });
        this.logger.warn(
          `Alipay precreate failed for ${outTradeNo}: ${resp.code} ${resp.subCode} ${resp.subMsg || resp.msg}`,
        );
        throw new BadRequestException({
          code: "ALIPAY_PRECREATE_FAILED",
          message: `创建支付二维码失败：${resp.subMsg || resp.msg || "请稍后重试"}`,
        });
      }

      const updated = await this.prisma.paymentOrder.update({
        where: { id: order.id },
        data: { qrCode: resp.qrCode },
      });

      return this.serializeOrder(updated);
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      await this.prisma.paymentOrder
        .update({ where: { id: order.id }, data: { status: "failed" } })
        .catch(() => {});
      throw new ServiceUnavailableException({
        code: "ALIPAY_GATEWAY_ERROR",
        message: e instanceof Error ? e.message : "连接支付宝网关失败",
      });
    }
  }

  /**
   * 轮询订单状态：若仍为 pending，主动调用 alipay.trade.query 同步一次；
   * 即使本地/内网收不到支付宝异步通知，轮询也能实时完成入账。
   */
  async queryOrder(userId: string, outTradeNo: string, isAdmin = false) {
    const order = await this.prisma.paymentOrder.findUnique({
      where: { outTradeNo },
    });
    if (!order || (!isAdmin && order.userId !== userId)) {
      throw new NotFoundException({
        code: "ORDER_NOT_FOUND",
        message: "订单不存在",
      });
    }

    if (order.status !== "pending") {
      return this.serializeOrder(order);
    }

    try {
      const resp = await this.alipay.query(outTradeNo);
      const tradeStatus = (resp.tradeStatus ?? "").toUpperCase();
      if (
        resp.code === "10000" &&
        (tradeStatus === "TRADE_SUCCESS" || tradeStatus === "TRADE_FINISHED")
      ) {
        await this.fulfillOrder({
          outTradeNo,
          tradeNo: resp.tradeNo ?? "",
          buyerLogonId: resp.buyerLogonId ?? null,
          totalAmountYuan: resp.totalAmount,
        });
        const refreshed = await this.prisma.paymentOrder.findUnique({
          where: { outTradeNo },
        });
        return this.serializeOrder(refreshed ?? order);
      }
      if (resp.code === "10000" && tradeStatus === "TRADE_CLOSED") {
        const closed = await this.prisma.paymentOrder.update({
          where: { id: order.id },
          data: { status: "closed" },
        });
        return this.serializeOrder(closed);
      }
    } catch (e) {
      this.logger.debug(
        `Alipay query failed for ${outTradeNo}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    // 超时未付款自动标 closed
    if (order.expiresAt.getTime() < Date.now()) {
      const closed = await this.prisma.paymentOrder.update({
        where: { id: order.id },
        data: { status: "closed" },
      });
      return this.serializeOrder(closed);
    }

    return this.serializeOrder(order);
  }

  /** 支付宝异步通知入口（免登录，靠 RSA2 验签） */
  async handleAlipayNotify(
    form: Record<string, string | undefined>,
  ): Promise<"success" | "failure"> {
    const ok = await this.alipay.verifyNotify(form);
    if (!ok) {
      this.logger.warn("Alipay notify signature verification failed");
      return "failure";
    }

    const cfg = await this.alipay.getConfig();
    if (form.app_id && cfg.appId && form.app_id !== cfg.appId) {
      this.logger.warn(`Alipay notify app_id mismatch: ${form.app_id}`);
      return "failure";
    }

    const tradeStatus = (form.trade_status ?? "").toUpperCase();
    const outTradeNo = (form.out_trade_no ?? "").trim();
    if (!outTradeNo) return "failure";

    if (tradeStatus === "TRADE_SUCCESS" || tradeStatus === "TRADE_FINISHED") {
      await this.fulfillOrder({
        outTradeNo,
        tradeNo: form.trade_no ?? "",
        buyerLogonId: form.buyer_logon_id ?? null,
        totalAmountYuan: form.total_amount,
      });
    } else if (tradeStatus === "TRADE_CLOSED") {
      await this.prisma.paymentOrder.updateMany({
        where: { outTradeNo, status: "pending" },
        data: { status: "closed" },
      });
    }

    return "success";
  }

  /**
   * 幂等履约：事务内抢占 pending -> paid，校验金额并延长/升级用户套餐。
   */
  private async fulfillOrder(input: {
    outTradeNo: string;
    tradeNo: string;
    buyerLogonId: string | null;
    totalAmountYuan?: string;
  }): Promise<boolean> {
    const { outTradeNo, tradeNo, buyerLogonId, totalAmountYuan } = input;

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.paymentOrder.findUnique({
        where: { outTradeNo },
      });
      if (!order || order.status !== "pending") {
        return false;
      }

      // 金额校验（防止异常回调篡改金额）
      if (totalAmountYuan !== undefined && totalAmountYuan !== "") {
        const paidFen = Math.round(Number(totalAmountYuan) * 100);
        if (!Number.isFinite(paidFen) || paidFen !== order.amountFen) {
          this.logger.error(
            `Amount mismatch for ${outTradeNo}: expected ${order.amountFen}, got ${paidFen}`,
          );
          return false;
        }
      }

      const now = new Date();
      // 条件更新抢占锁，避免异步通知与轮询并发重复发货
      const updated = await tx.paymentOrder.updateMany({
        where: { id: order.id, status: "pending" },
        data: {
          status: "paid",
          tradeNo: tradeNo || undefined,
          buyerLogonId: buyerLogonId || undefined,
          paidAt: now,
        },
      });
      if (updated.count === 0) {
        return false;
      }

      const user = await tx.user.findUnique({
        where: { id: order.userId },
        select: { plan: true, planExpiresAt: true },
      });

      const addMs = order.durationDays * 24 * 60 * 60 * 1000;
      const currentExpiryMs =
        user?.planExpiresAt && user.planExpiresAt.getTime() > now.getTime()
          ? user.planExpiresAt.getTime()
          : now.getTime();

      // 同级或更低级续费：顺延到期时间；更高级套餐直接升级并在剩余有效期内叠加
      const nextPlan =
        (PLAN_RANK[order.targetPlan] ?? 0) >= (PLAN_RANK[user?.plan ?? "free"] ?? 0)
          ? order.targetPlan
          : user?.plan ?? order.targetPlan;

      const nextExpiresAt = new Date(currentExpiryMs + addMs);

      await tx.user.update({
        where: { id: order.userId },
        data: {
          plan: nextPlan,
          planExpiresAt: nextExpiresAt,
        },
      });

      // 发送站内通知
      await tx.notification
        .create({
          data: {
            id: ulid(),
            userId: order.userId,
            category: "system",
            title: `已成功开通 ${order.subject}`,
            summary: `实付 ¥${fenToYuan(order.amountFen)}，当前会员有效期至 ${nextExpiresAt.toISOString().slice(0, 10)}。`,
            link: "/pricing",
          },
        })
        .catch(() => {});

      this.logger.log(
        `Fulfilled order ${outTradeNo} for user ${order.userId} -> ${nextPlan} until ${nextExpiresAt.toISOString()}`,
      );
      return true;
    });
  }

  async listUserOrders(userId: string) {
    const rows = await this.prisma.paymentOrder.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    return { items: rows.map((r) => this.serializeOrder(r)) };
  }

  // ===========================================================================
  // 管理后台财务与订单接口
  // ===========================================================================

  async getAdminBillingOverview() {
    const now = new Date();
    const bjNow = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    const todayStart = new Date(
      Date.UTC(bjNow.getUTCFullYear(), bjNow.getUTCMonth(), bjNow.getUTCDate()) -
        8 * 60 * 60 * 1000,
    );
    const monthStart = new Date(
      Date.UTC(bjNow.getUTCFullYear(), bjNow.getUTCMonth(), 1) -
        8 * 60 * 60 * 1000,
    );

    const [totalPaid, todayPaid, monthPaid, pendingCount, paidUsers, totalUsers, alipayCfg] =
      await Promise.all([
        this.prisma.paymentOrder.aggregate({
          where: { status: "paid" },
          _sum: { amountFen: true },
          _count: { _all: true },
        }),
        this.prisma.paymentOrder.aggregate({
          where: { status: "paid", paidAt: { gte: todayStart } },
          _sum: { amountFen: true },
          _count: { _all: true },
        }),
        this.prisma.paymentOrder.aggregate({
          where: { status: "paid", paidAt: { gte: monthStart } },
          _sum: { amountFen: true },
          _count: { _all: true },
        }),
        this.prisma.paymentOrder.count({ where: { status: "pending" } }),
        this.prisma.paymentOrder.groupBy({
          by: ["userId"],
          where: { status: "paid" },
        }),
        this.prisma.user.count(),
        this.alipay.getMaskedConfig(),
      ]);

    return {
      kpis: {
        totalRevenueFen: totalPaid._sum.amountFen ?? 0,
        totalPaidOrders: totalPaid._count._all,
        todayRevenueFen: todayPaid._sum.amountFen ?? 0,
        todayPaidOrders: todayPaid._count._all,
        monthRevenueFen: monthPaid._sum.amountFen ?? 0,
        monthPaidOrders: monthPaid._count._all,
        pendingOrders: pendingCount,
        payingUsers: paidUsers.length,
        conversionRate:
          totalUsers > 0
            ? Math.round((paidUsers.length / totalUsers) * 1000) / 10
            : 0,
      },
      alipay: alipayCfg,
    };
  }

  async listAdminOrders(query: { status?: string; q?: string; limit?: number }) {
    const limit = Math.min(100, Math.max(10, query.limit ?? 50));
    const where: Record<string, unknown> = {};
    if (query.status && ["pending", "paid", "closed", "failed"].includes(query.status)) {
      where.status = query.status;
    }
    if (query.q?.trim()) {
      const kw = query.q.trim();
      where.OR = [
        { outTradeNo: { contains: kw, mode: "insensitive" } },
        { tradeNo: { contains: kw, mode: "insensitive" } },
        { user: { email: { contains: kw, mode: "insensitive" } } },
      ];
    }

    const [total, rows] = await Promise.all([
      this.prisma.paymentOrder.count({ where }),
      this.prisma.paymentOrder.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: limit,
        include: {
          user: { select: { id: true, email: true, displayName: true, plan: true } },
        },
      }),
    ]);

    return {
      total,
      items: rows.map((r) => ({
        ...this.serializeOrder(r),
        userEmail: r.user.email,
        userDisplayName: r.user.displayName,
        userPlan: r.user.plan,
      })),
    };
  }

  private serializeOrder(o: {
    id: string;
    outTradeNo: string;
    planCode: string;
    targetPlan: string;
    durationDays: number;
    subject: string;
    amountFen: number;
    provider: string;
    status: string;
    qrCode: string | null;
    tradeNo: string | null;
    buyerLogonId: string | null;
    paidAt: Date | null;
    expiresAt: Date;
    createdAt: Date;
  }) {
    return {
      id: o.id,
      outTradeNo: o.outTradeNo,
      planCode: o.planCode,
      targetPlan: o.targetPlan,
      durationDays: o.durationDays,
      subject: o.subject,
      amountFen: o.amountFen,
      amountYuan: fenToYuan(o.amountFen),
      provider: o.provider,
      status: o.status,
      qrCode: o.status === "pending" ? o.qrCode : null,
      tradeNo: o.tradeNo,
      buyerLogonId: o.buyerLogonId,
      paidAt: o.paidAt ? o.paidAt.toISOString() : null,
      expiresAt: o.expiresAt.toISOString(),
      createdAt: o.createdAt.toISOString(),
    };
  }
}
