/**
 * 支付宝当面付（Face-to-Face 扫码支付）OpenAPI 2.0 原生实现。
 *
 * 参考 /Users/caiwu/code/outlookEmail/alipay_pay.py：
 * - 配置持久化在 SiteConfig(key="alipay_config")，后台可热更新；同时支持环境变量兜底。
 * - 自动归一 PEM 格式：兼容完整 PEM / 裸 Base64 / PKCS#8 / PKCS#1。
 * - 只依赖 Node.js 原生 crypto + fetch，零第三方 SDK 依赖。
 * - 提供 precreate（扫码下单）、query（主动查单）、verifyNotify（异步通知验签）、
 *   testConnectivity（网关与签名连通性检测）。
 */
import * as crypto from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";
import * as tls from "node:tls";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";

const PROD_GATEWAY = "https://openapi.alipay.com/gateway.do";
const SANDBOX_GATEWAY = "https://openapi-sandbox.dl.alipaydev.com/gateway.do";
const SITE_CONFIG_KEY = "alipay_config";

export interface AlipayConfigData {
  enabled: boolean;
  appId: string;
  appPrivateKey: string;
  alipayPublicKey: string;
  sandbox: boolean;
  notifyUrl: string;
  qrTtlSec: number;
}

export interface MaskedAlipayConfig {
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

export interface AlipayPrecreateResult {
  code: string;
  msg: string;
  subCode?: string;
  subMsg?: string;
  outTradeNo?: string;
  qrCode?: string;
}

export interface AlipayQueryResult {
  code: string;
  msg: string;
  subCode?: string;
  subMsg?: string;
  outTradeNo?: string;
  tradeNo?: string;
  tradeStatus?: string; // WAIT_BUYER_PAY | TRADE_CLOSED | TRADE_SUCCESS | TRADE_FINISHED
  totalAmount?: string;
  buyerLogonId?: string;
}

function wrapPem(base64Body: string, header: string, footer: string): string {
  const clean = base64Body.replace(/\s+/g, "");
  const lines = clean.match(/.{1,64}/g) ?? [];
  return `${header}\n${lines.join("\n")}\n${footer}\n`;
}

function parsePrivateKey(raw: string): crypto.KeyObject {
  const s = (raw ?? "").trim();
  if (!s) throw new Error("应用私钥为空");
  if (s.startsWith("-----BEGIN")) {
    return crypto.createPrivateKey(s);
  }
  // 兼容 PKCS#8（MIIEv...）与 PKCS#1（MIIEp...）两种裸 Base64
  try {
    return crypto.createPrivateKey(
      wrapPem(s, "-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY-----"),
    );
  } catch {
    return crypto.createPrivateKey(
      wrapPem(s, "-----BEGIN RSA PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----"),
    );
  }
}

function parsePublicKey(raw: string): crypto.KeyObject {
  const s = (raw ?? "").trim();
  if (!s) throw new Error("支付宝公钥为空");
  if (s.startsWith("-----BEGIN")) {
    return crypto.createPublicKey(s);
  }
  return crypto.createPublicKey(
    wrapPem(s, "-----BEGIN PUBLIC KEY-----", "-----END PUBLIC KEY-----"),
  );
}

/** 支付宝要求的北京时间时间戳 YYYY-MM-DD HH:mm:ss */
function alipayTimestamp(now: Date = new Date()): string {
  const bj = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return bj.toISOString().replace("T", " ").slice(0, 19);
}

/** 按支付宝 OpenAPI 规范拼接待签名字符串（按 ASCII 升序，跳过空值和 sign） */
function buildSignContent(
  params: Record<string, string | undefined | null>,
  excludeSignType = false,
): string {
  return Object.keys(params)
    .filter((k) => {
      if (k === "sign") return false;
      if (excludeSignType && k === "sign_type") return false;
      const v = params[k];
      return v !== undefined && v !== null && v !== "";
    })
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
}

function maskKey(val: string): string {
  const s = (val ?? "").replace(/-----.*-----/g, "").replace(/\s+/g, "");
  if (!s) return "";
  if (s.length <= 16) return "****";
  return `${s.slice(0, 8)}…${s.slice(-6)} (${s.length} 字符)`;
}

@Injectable()
export class AlipayService {
  private readonly logger = new Logger("AlipayService");
  private cache: { cfg: AlipayConfigData; loadedAt: number } | null = null;
  private readonly CACHE_TTL_MS = 15_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  invalidateCache(): void {
    this.cache = null;
  }

  async getConfig(): Promise<AlipayConfigData> {
    if (this.cache && Date.now() - this.cache.loadedAt < this.CACHE_TTL_MS) {
      return this.cache.cfg;
    }

    const envDefault: AlipayConfigData = {
      enabled: this.config.get<string>("ALIPAY_ENABLED", "1") !== "0",
      appId: (this.config.get<string>("ALIPAY_APP_ID") ?? "").trim(),
      appPrivateKey: (this.config.get<string>("ALIPAY_APP_PRIVATE_KEY") ?? "").trim(),
      alipayPublicKey: (this.config.get<string>("ALIPAY_PUBLIC_KEY") ?? "").trim(),
      sandbox: this.config.get<string>("ALIPAY_SANDBOX", "0") === "1",
      notifyUrl: (this.config.get<string>("ALIPAY_NOTIFY_URL") ?? "").trim(),
      qrTtlSec: Number(this.config.get<string>("ALIPAY_QR_TTL_SEC") ?? 300) || 300,
    };

    const row = await this.prisma.siteConfig.findUnique({
      where: { key: SITE_CONFIG_KEY },
    });
    const stored =
      row && row.value && typeof row.value === "object"
        ? (row.value as Partial<AlipayConfigData>)
        : {};

    const cfg: AlipayConfigData = {
      enabled:
        typeof stored.enabled === "boolean" ? stored.enabled : envDefault.enabled,
      appId: (stored.appId ?? envDefault.appId ?? "").trim(),
      appPrivateKey: (stored.appPrivateKey ?? envDefault.appPrivateKey ?? "").trim(),
      alipayPublicKey: (stored.alipayPublicKey ?? envDefault.alipayPublicKey ?? "").trim(),
      sandbox:
        typeof stored.sandbox === "boolean" ? stored.sandbox : envDefault.sandbox,
      notifyUrl: (stored.notifyUrl ?? envDefault.notifyUrl ?? "").trim(),
      qrTtlSec: Math.max(
        60,
        Math.min(1800, Number(stored.qrTtlSec ?? envDefault.qrTtlSec) || 300),
      ),
    };

    this.cache = { cfg, loadedAt: Date.now() };
    return cfg;
  }

  async isConfigured(): Promise<boolean> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.appId || !cfg.appPrivateKey || !cfg.alipayPublicKey) {
      return false;
    }
    try {
      parsePrivateKey(cfg.appPrivateKey);
      parsePublicKey(cfg.alipayPublicKey);
      return true;
    } catch {
      return false;
    }
  }

  async getMaskedConfig(): Promise<MaskedAlipayConfig> {
    const cfg = await this.getConfig();
    const configured = await this.isConfigured();
    return {
      enabled: cfg.enabled,
      configured,
      appId: cfg.appId,
      hasPrivateKey: Boolean(cfg.appPrivateKey),
      privateKeyPreview: maskKey(cfg.appPrivateKey),
      hasPublicKey: Boolean(cfg.alipayPublicKey),
      publicKeyPreview: maskKey(cfg.alipayPublicKey),
      sandbox: cfg.sandbox,
      notifyUrl: cfg.notifyUrl,
      qrTtlSec: cfg.qrTtlSec,
    };
  }

  async saveConfig(
    patch: Partial<{
      enabled: boolean;
      appId: string;
      appPrivateKey: string;
      alipayPublicKey: string;
      sandbox: boolean;
      notifyUrl: string;
      qrTtlSec: number;
    }>,
  ): Promise<MaskedAlipayConfig> {
    const current = await this.getConfig();
    const next: AlipayConfigData = {
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
      appId:
        typeof patch.appId === "string" ? patch.appId.trim() : current.appId,
      // 留空字符串时保留原密钥，避免后台保存其他字段误清空私钥
      appPrivateKey:
        typeof patch.appPrivateKey === "string" && patch.appPrivateKey.trim()
          ? patch.appPrivateKey.trim()
          : current.appPrivateKey,
      alipayPublicKey:
        typeof patch.alipayPublicKey === "string" && patch.alipayPublicKey.trim()
          ? patch.alipayPublicKey.trim()
          : current.alipayPublicKey,
      sandbox:
        typeof patch.sandbox === "boolean" ? patch.sandbox : current.sandbox,
      notifyUrl:
        typeof patch.notifyUrl === "string"
          ? patch.notifyUrl.trim()
          : current.notifyUrl,
      qrTtlSec:
        typeof patch.qrTtlSec === "number" && Number.isFinite(patch.qrTtlSec)
          ? Math.max(60, Math.min(1800, Math.round(patch.qrTtlSec)))
          : current.qrTtlSec,
    };

    // 如果传了新密钥，立即校验格式合法性
    if (patch.appPrivateKey && patch.appPrivateKey.trim()) {
      parsePrivateKey(next.appPrivateKey);
    }
    if (patch.alipayPublicKey && patch.alipayPublicKey.trim()) {
      parsePublicKey(next.alipayPublicKey);
    }

    await this.prisma.siteConfig.upsert({
      where: { key: SITE_CONFIG_KEY },
      update: { value: next as unknown as Prisma.InputJsonValue },
      create: {
        key: SITE_CONFIG_KEY,
        value: next as unknown as Prisma.InputJsonValue,
      },
    });
    this.invalidateCache();
    return this.getMaskedConfig();
  }

  private async execute<T extends Record<string, unknown>>(
    method: string,
    bizContent: Record<string, unknown>,
    opts?: { notifyUrl?: string },
  ): Promise<T> {
    const cfg = await this.getConfig();
    if (!cfg.appId || !cfg.appPrivateKey || !cfg.alipayPublicKey) {
      throw new Error("支付宝当面付尚未完成配置");
    }

    const privateKey = parsePrivateKey(cfg.appPrivateKey);
    const params: Record<string, string> = {
      app_id: cfg.appId,
      method,
      format: "JSON",
      charset: "utf-8",
      sign_type: "RSA2",
      timestamp: alipayTimestamp(),
      version: "1.0",
      biz_content: JSON.stringify(bizContent),
    };
    const notify = opts?.notifyUrl ?? cfg.notifyUrl;
    if (notify) {
      params.notify_url = notify;
    }

    const content = buildSignContent(params, false);
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(content, "utf8");
    params.sign = signer.sign(privateKey, "base64");

    const gateway = cfg.sandbox ? SANDBOX_GATEWAY : PROD_GATEWAY;
    const body = new URLSearchParams(params).toString();
    const proxyUrl = (this.config.get<string>("ALIPAY_PROXY") ?? "").trim();

    const text = proxyUrl
      ? await this.postViaHttpProxy(gateway, body, proxyUrl)
      : await this.postDirect(gateway, body);

    const json = JSON.parse(text) as Record<string, unknown>;
    const respKey = `${method.replace(/\./g, "_")}_response`;
    const payload = (json[respKey] ?? {}) as T;
    return payload;
  }

  private async postDirect(url: string, body: string): Promise<string> {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`支付宝网关 HTTP ${res.status}`);
    }
    return res.text();
  }

  /** 通过 HTTP CONNECT 隧道代理访问支付宝网关（仅影响支付宝请求，零外部依赖） */
  private postViaHttpProxy(
    targetUrl: string,
    body: string,
    proxyUrl: string,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const target = new URL(targetUrl);
      const proxy = new URL(proxyUrl);
      const targetPort = Number(target.port || 443);
      const proxyPort = Number(proxy.port || 80);

      const connectHeaders: Record<string, string> = {
        Host: `${target.hostname}:${targetPort}`,
      };
      if (proxy.username || proxy.password) {
        const auth = Buffer.from(
          `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`,
        ).toString("base64");
        connectHeaders["Proxy-Authorization"] = `Basic ${auth}`;
      }

      const connectReq = http.request({
        host: proxy.hostname,
        port: proxyPort,
        method: "CONNECT",
        path: `${target.hostname}:${targetPort}`,
        headers: connectHeaders,
        timeout: 15_000,
      });

      connectReq.on("error", (err) => reject(new Error(`代理连接失败: ${err.message}`)));
      connectReq.on("timeout", () => {
        connectReq.destroy();
        reject(new Error("代理连接超时"));
      });

      connectReq.on("connect", (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`代理 CONNECT 失败: HTTP ${res.statusCode}`));
          return;
        }

        const tlsSocket = tls.connect({
          socket,
          servername: target.hostname,
        });

        const req = https.request(
          {
            hostname: target.hostname,
            port: targetPort,
            path: target.pathname + target.search,
            method: "POST",
            createConnection: () => tlsSocket,
            headers: {
              Host: target.hostname,
              "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
              "Content-Length": Buffer.byteLength(body, "utf8"),
              Connection: "close",
            },
            timeout: 15_000,
          },
          (httpsRes) => {
            const chunks: Buffer[] = [];
            httpsRes.on("data", (c: Buffer) => chunks.push(c));
            httpsRes.on("end", () => {
              const text = Buffer.concat(chunks).toString("utf8");
              if ((httpsRes.statusCode ?? 500) >= 400) {
                reject(new Error(`支付宝网关 HTTP ${httpsRes.statusCode}`));
              } else {
                resolve(text);
              }
            });
          },
        );

        req.on("error", (err) => reject(new Error(`支付宝请求失败: ${err.message}`)));
        req.on("timeout", () => {
          req.destroy();
          reject(new Error("支付宝网关请求超时"));
        });
        req.write(body);
        req.end();
      });

      connectReq.end();
    });
  }

  async precreate(input: {
    outTradeNo: string;
    totalAmountYuan: string;
    subject: string;
    timeoutMinutes?: number;
  }): Promise<AlipayPrecreateResult> {
    const timeout = Math.max(1, Math.min(30, input.timeoutMinutes ?? 5));
    const raw = await this.execute<Record<string, string>>(
      "alipay.trade.precreate",
      {
        out_trade_no: input.outTradeNo,
        total_amount: input.totalAmountYuan,
        subject: input.subject,
        timeout_express: `${timeout}m`,
      },
    );
    return {
      code: String(raw.code ?? ""),
      msg: String(raw.msg ?? ""),
      subCode: raw.sub_code,
      subMsg: raw.sub_msg,
      outTradeNo: raw.out_trade_no,
      qrCode: raw.qr_code,
    };
  }

  async query(outTradeNo: string): Promise<AlipayQueryResult> {
    const raw = await this.execute<Record<string, string>>(
      "alipay.trade.query",
      {
        out_trade_no: outTradeNo,
      },
      { notifyUrl: "" },
    );
    return {
      code: String(raw.code ?? ""),
      msg: String(raw.msg ?? ""),
      subCode: raw.sub_code,
      subMsg: raw.sub_msg,
      outTradeNo: raw.out_trade_no,
      tradeNo: raw.trade_no,
      tradeStatus: raw.trade_status,
      totalAmount: raw.total_amount,
      buyerLogonId: raw.buyer_logon_id,
    };
  }

  async verifyNotify(form: Record<string, string | undefined>): Promise<boolean> {
    try {
      const cfg = await this.getConfig();
      if (!cfg.alipayPublicKey) return false;
      const sign = form.sign;
      if (!sign) return false;
      const publicKey = parsePublicKey(cfg.alipayPublicKey);
      const content = buildSignContent(form, true);
      const verifier = crypto.createVerify("RSA-SHA256");
      verifier.update(content, "utf8");
      return verifier.verify(publicKey, sign, "base64");
    } catch (e) {
      this.logger.warn(
        `Alipay notify verify failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return false;
    }
  }

  /** 测试网关与密钥签名是否可用：查询一个不存在的测试单号，收到 ACQ.TRADE_NOT_EXIST 即表示签名与网关均正常 */
  async testConnectivity(): Promise<{ ok: boolean; message: string }> {
    try {
      const res = await this.query(`TEST_PING_${Date.now()}`);
      if (res.code === "10000" || res.subCode === "ACQ.TRADE_NOT_EXIST") {
        return {
          ok: true,
          message: "网关连接与 RSA2 签名校验通过（当面付可用）",
        };
      }
      return {
        ok: false,
        message: `支付宝返回错误：${res.subCode || res.code} ${res.subMsg || res.msg}`,
      };
    } catch (e) {
      return {
        ok: false,
        message: e instanceof Error ? e.message : "连接支付宝网关失败",
      };
    }
  }
}
