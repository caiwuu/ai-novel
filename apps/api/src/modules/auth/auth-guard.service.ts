/**
 * 登录 / 注册反自动化防护：Cloudflare Turnstile + 工作量证明（PoW）+ Redis 防重放。
 *
 * 互补双层设计（参考 /Users/caiwu/code/outlookEmail/pow_guard.py）：
 * 1) 工作量证明（PoW，fail-closed）：无状态 HMAC 签发 + WebCrypto 求解 + Redis 一次性防重放。
 * 2) Cloudflare Turnstile（官方成熟人机验证）：前端加载官方 Turnstile Widget，后端调
 *    siteverify 验票；若 Cloudflare 网络超时则 fail-open（此时 PoW 仍保持 fail-closed 拦截）。
 *
 * 配置持久化在 SiteConfig(key="security_config")，后台可热更新，环境变量兜底：
 *   AUTH_POW_ENABLED / AUTH_POW_DIFFICULTY / TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY
 */
import * as crypto from "node:crypto";
import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import Redis from "ioredis";
import type { AuthChallengeProof, AuthChallengeResponse } from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";

const SECURITY_CONFIG_KEY = "security_config";
const CHALLENGE_TTL_SEC = 300;
const MIN_DIFFICULTY = 12;
const MAX_DIFFICULTY = 24;
const DEFAULT_DIFFICULTY = 18;
const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface SecurityConfigData {
  powEnabled: boolean;
  powDifficulty: number;
  turnstileEnabled: boolean;
  turnstileSiteKey: string;
  turnstileSecretKey: string;
}

export interface MaskedSecurityConfig {
  powEnabled: boolean;
  powDifficulty: number;
  turnstileEnabled: boolean;
  turnstileConfigured: boolean;
  turnstileSiteKey: string;
  hasTurnstileSecret: boolean;
  turnstileSecretPreview: string;
}

function leadingZeroBits(buf: Buffer): number {
  let bits = 0;
  for (const byte of buf) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    let mask = 0x80;
    while ((byte & mask) === 0 && mask > 0) {
      bits += 1;
      mask >>= 1;
    }
    break;
  }
  return bits;
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function maskSecret(val: string): string {
  const s = (val ?? "").trim();
  if (!s) return "";
  if (s.length <= 10) return "****";
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

@Injectable()
export class AuthGuardService implements OnModuleDestroy {
  private readonly logger = new Logger("AuthGuardService");
  private redis: Redis | null = null;
  private readonly memoryUsed = new Map<string, number>();
  private cfgCache: { data: SecurityConfigData; loadedAt: number } | null = null;
  private readonly CACHE_TTL_MS = 15_000;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    const redisUrl = this.config.get<string>("REDIS_URL");
    if (redisUrl) {
      this.redis = new Redis(redisUrl, {
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        lazyConnect: true,
      });
      this.redis.on("error", (err) => {
        this.logger.debug(`Redis replay guard warning: ${err.message}`);
      });
    }
  }

  async onModuleDestroy() {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
    }
  }

  private isSaas(): boolean {
    return this.config.get<string>("APP_MODE", "single") === "saas";
  }

  private getSecret(): string {
    return this.config.get<string>("APP_SECRET") || "ai-novel-dev-pow-secret";
  }

  async getSecurityConfig(): Promise<SecurityConfigData> {
    if (this.cfgCache && Date.now() - this.cfgCache.loadedAt < this.CACHE_TTL_MS) {
      return this.cfgCache.data;
    }

    const envDiff = Number(
      this.config.get<string>("AUTH_POW_DIFFICULTY", String(DEFAULT_DIFFICULTY)),
    );
    const envDefault: SecurityConfigData = {
      powEnabled: this.config.get<string>("AUTH_POW_ENABLED", "1") !== "0",
      powDifficulty: Number.isFinite(envDiff)
        ? Math.max(MIN_DIFFICULTY, Math.min(MAX_DIFFICULTY, Math.round(envDiff)))
        : DEFAULT_DIFFICULTY,
      turnstileEnabled: this.config.get<string>("TURNSTILE_ENABLED", "1") !== "0",
      turnstileSiteKey: (this.config.get<string>("TURNSTILE_SITE_KEY") ?? "").trim(),
      turnstileSecretKey: (this.config.get<string>("TURNSTILE_SECRET_KEY") ?? "").trim(),
    };

    const row = await this.prisma.siteConfig.findUnique({
      where: { key: SECURITY_CONFIG_KEY },
    });
    const stored =
      row && row.value && typeof row.value === "object"
        ? (row.value as Partial<SecurityConfigData>)
        : {};

    const rawDiff =
      typeof stored.powDifficulty === "number" && Number.isFinite(stored.powDifficulty)
        ? stored.powDifficulty
        : envDefault.powDifficulty;

    const data: SecurityConfigData = {
      powEnabled:
        typeof stored.powEnabled === "boolean"
          ? stored.powEnabled
          : envDefault.powEnabled,
      powDifficulty: Math.max(
        MIN_DIFFICULTY,
        Math.min(MAX_DIFFICULTY, Math.round(rawDiff)),
      ),
      turnstileEnabled:
        typeof stored.turnstileEnabled === "boolean"
          ? stored.turnstileEnabled
          : envDefault.turnstileEnabled,
      turnstileSiteKey: (
        stored.turnstileSiteKey ?? envDefault.turnstileSiteKey ?? ""
      ).trim(),
      turnstileSecretKey: (
        stored.turnstileSecretKey ?? envDefault.turnstileSecretKey ?? ""
      ).trim(),
    };

    this.cfgCache = { data, loadedAt: Date.now() };
    return data;
  }

  async getMaskedSecurityConfig(): Promise<MaskedSecurityConfig> {
    const cfg = await this.getSecurityConfig();
    return {
      powEnabled: cfg.powEnabled,
      powDifficulty: cfg.powDifficulty,
      turnstileEnabled: cfg.turnstileEnabled,
      turnstileConfigured: Boolean(
        cfg.turnstileEnabled && cfg.turnstileSiteKey && cfg.turnstileSecretKey,
      ),
      turnstileSiteKey: cfg.turnstileSiteKey,
      hasTurnstileSecret: Boolean(cfg.turnstileSecretKey),
      turnstileSecretPreview: maskSecret(cfg.turnstileSecretKey),
    };
  }

  async saveSecurityConfig(
    patch: Partial<{
      powEnabled: boolean;
      powDifficulty: number;
      turnstileEnabled: boolean;
      turnstileSiteKey: string;
      turnstileSecretKey: string;
    }>,
  ): Promise<MaskedSecurityConfig> {
    const current = await this.getSecurityConfig();
    const next: SecurityConfigData = {
      powEnabled:
        typeof patch.powEnabled === "boolean"
          ? patch.powEnabled
          : current.powEnabled,
      powDifficulty:
        typeof patch.powDifficulty === "number" &&
        Number.isFinite(patch.powDifficulty)
          ? Math.max(
              MIN_DIFFICULTY,
              Math.min(MAX_DIFFICULTY, Math.round(patch.powDifficulty)),
            )
          : current.powDifficulty,
      turnstileEnabled:
        typeof patch.turnstileEnabled === "boolean"
          ? patch.turnstileEnabled
          : current.turnstileEnabled,
      turnstileSiteKey:
        typeof patch.turnstileSiteKey === "string"
          ? patch.turnstileSiteKey.trim()
          : current.turnstileSiteKey,
      turnstileSecretKey:
        typeof patch.turnstileSecretKey === "string" &&
        patch.turnstileSecretKey.trim()
          ? patch.turnstileSecretKey.trim()
          : current.turnstileSecretKey,
    };

    await this.prisma.siteConfig.upsert({
      where: { key: SECURITY_CONFIG_KEY },
      update: { value: next as unknown as Prisma.InputJsonValue },
      create: {
        key: SECURITY_CONFIG_KEY,
        value: next as unknown as Prisma.InputJsonValue,
      },
    });
    this.cfgCache = null;
    return this.getMaskedSecurityConfig();
  }

  private sign(nonce: string, ts: number, diff: number): string {
    return crypto
      .createHmac("sha256", this.getSecret())
      .update(`${nonce}.${ts}.${diff}`)
      .digest("hex")
      .slice(0, 16);
  }

  async issueChallenge(): Promise<AuthChallengeResponse> {
    if (!this.isSaas()) {
      return { active: false };
    }
    const cfg = await this.getSecurityConfig();
    const turnstileActive = Boolean(
      cfg.turnstileEnabled && cfg.turnstileSiteKey && cfg.turnstileSecretKey,
    );

    if (!cfg.powEnabled && !turnstileActive) {
      return { active: false };
    }

    const resp: AuthChallengeResponse = {
      active: cfg.powEnabled,
      ...(turnstileActive ? { turnstileSiteKey: cfg.turnstileSiteKey } : {}),
    };

    if (cfg.powEnabled) {
      const nonce = crypto.randomBytes(12).toString("hex");
      const ts = Math.floor(Date.now() / 1000);
      const sig = this.sign(nonce, ts, cfg.powDifficulty);
      resp.challenge = `${nonce}.${ts}.${cfg.powDifficulty}.${sig}`;
      resp.difficulty = cfg.powDifficulty;
      resp.ttl = CHALLENGE_TTL_SEC;
    }

    return resp;
  }

  private async markUsedOnce(nonce: string): Promise<boolean> {
    if (this.redis) {
      try {
        const res = await this.redis.set(
          `auth:challenge:used:${nonce}`,
          "1",
          "EX",
          CHALLENGE_TTL_SEC + 60,
          "NX",
        );
        return res === "OK";
      } catch {
        // 退化到内存兜底
      }
    }

    const now = Date.now();
    if (this.memoryUsed.size > 2000) {
      for (const [k, exp] of this.memoryUsed) {
        if (exp < now) this.memoryUsed.delete(k);
      }
    }
    if (this.memoryUsed.has(nonce)) {
      return false;
    }
    this.memoryUsed.set(nonce, now + (CHALLENGE_TTL_SEC + 60) * 1000);
    return true;
  }

  private reject(message: string): never {
    throw new BadRequestException({
      error: {
        code: "AUTH_CHALLENGE_FAILED",
        message,
      },
    });
  }

  private async verifyTurnstile(
    token: string,
    secretKey: string,
    remoteIp?: string,
  ): Promise<void> {
    if (!token) {
      this.reject("请先完成人机安全验证后再提交");
    }

    try {
      const form = new URLSearchParams({
        secret: secretKey,
        response: token,
      });
      if (remoteIp) form.set("remoteip", remoteIp);

      const res = await fetch(TURNSTILE_VERIFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        this.logger.warn(`Turnstile siteverify HTTP ${res.status}, fail-open`);
        return;
      }
      const data = (await res.json()) as {
        success?: boolean;
        "error-codes"?: string[];
      };
      if (!data.success) {
        this.logger.warn(
          `Turnstile rejected: ${(data["error-codes"] ?? []).join(",")}`,
        );
        this.reject("人机验证未通过或已过期，请重新验证");
      }
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      // Cloudflare 网络抖动时 fail-open，由 fail-closed 的 PoW 兜底拦截
      this.logger.warn(
        `Turnstile verify network error (fail-open): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async verifyProof(proof: AuthChallengeProof, remoteIp?: string): Promise<void> {
    if (!this.isSaas()) return;
    const cfg = await this.getSecurityConfig();

    // 1) Cloudflare Turnstile 校验（如已启用并配置）
    if (cfg.turnstileEnabled && cfg.turnstileSiteKey && cfg.turnstileSecretKey) {
      await this.verifyTurnstile(
        (proof.turnstileToken ?? "").trim(),
        cfg.turnstileSecretKey,
        remoteIp,
      );
    }

    // 2) 工作量证明（PoW）校验（fail-closed）
    if (!cfg.powEnabled) return;

    const challenge = (proof.challenge ?? "").trim();
    const powSolution =
      proof.powSolution !== undefined ? String(proof.powSolution).trim() : "";

    if (!challenge || !powSolution) {
      this.reject("安全校验尚未完成，请稍候重试");
    }

    const parts = challenge.split(".");
    if (parts.length !== 4) {
      this.reject("工作量证明格式错误，请刷新重试");
    }

    const [nonce, tsStr, diffStr, sig] = parts;
    const ts = Number(tsStr);
    const diff = Number(diffStr);
    if (!nonce || !Number.isInteger(ts) || !Number.isInteger(diff)) {
      this.reject("工作量证明参数无效，请刷新重试");
    }

    if (!safeEqualHex(sig, this.sign(nonce, ts, diff))) {
      this.reject("工作量证明签名无效，请刷新重试");
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - ts > CHALLENGE_TTL_SEC || ts - nowSec > 30) {
      this.reject("安全验证已过期，请刷新重试");
    }

    if (diff < MIN_DIFFICULTY) {
      this.reject("工作量证明难度不合法");
    }

    const digest = crypto
      .createHash("sha256")
      .update(`${challenge}:${powSolution}`)
      .digest();
    if (leadingZeroBits(digest) < diff) {
      this.reject("工作量证明未达标，请重试");
    }

    const fresh = await this.markUsedOnce(nonce);
    if (!fresh) {
      this.reject("安全验证已被使用，请刷新重试");
    }
  }
}
