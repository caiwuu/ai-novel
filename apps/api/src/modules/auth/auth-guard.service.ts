/**
 * 登录 / 注册反自动化防护：工作量证明（PoW）+ 滑块人机验证 + Redis 一次性防重放。
 *
 * 参考 /Users/caiwu/code/outlookEmail/pow_guard.py：
 * - 无状态签发：challenge = `${nonce}.${ts}.${difficulty}.${targetPercent}.${sig}`
 *   使用 APP_SECRET 做 HMAC-SHA256 签名，防伪造、防篡改难度或滑块目标位。
 * - fail-closed：SaaS 模式下开启后，缺失 / 签名非法 / 过期 / 难度不达标 / 滑块偏离 /
 *   耗时异常 / 重放一律拒绝（400 AUTH_CHALLENGE_FAILED）。
 * - 一次性消费：使用 Redis `SET key 1 EX 360 NX` 原子防重放（Redis 不可用时退化为内存 Set）。
 */
import * as crypto from "node:crypto";
import { BadRequestException, Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import type { AuthChallengeProof, AuthChallengeResponse } from "@ai-novel/shared";

const CHALLENGE_TTL_SEC = 300;
const MIN_DIFFICULTY = 12;
const MAX_DIFFICULTY = 24;
const DEFAULT_DIFFICULTY = 18;
const SLIDER_TOLERANCE = 6; // ±6% 容差

function leadingZeroBits(buf: Buffer): number {
  let bits = 0;
  for (const byte of buf) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    // 找最高位 1 的位置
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

@Injectable()
export class AuthGuardService implements OnModuleDestroy {
  private readonly logger = new Logger("AuthGuardService");
  private redis: Redis | null = null;
  /** Redis 不可用时的内存防重放兜底（nonce -> expiresAtMs） */
  private readonly memoryUsed = new Map<string, number>();

  constructor(private readonly config: ConfigService) {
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

  isEnabled(): boolean {
    const mode = this.config.get<string>("APP_MODE", "single");
    if (mode !== "saas") return false;
    return this.config.get<string>("AUTH_POW_ENABLED", "1") !== "0";
  }

  private getDifficulty(): number {
    const raw = Number(this.config.get<string>("AUTH_POW_DIFFICULTY", String(DEFAULT_DIFFICULTY)));
    if (!Number.isFinite(raw)) return DEFAULT_DIFFICULTY;
    return Math.max(MIN_DIFFICULTY, Math.min(MAX_DIFFICULTY, Math.round(raw)));
  }

  private getSecret(): string {
    return this.config.get<string>("APP_SECRET") || "ai-novel-dev-pow-secret";
  }

  private sign(nonce: string, ts: number, diff: number, targetPercent: number): string {
    return crypto
      .createHmac("sha256", this.getSecret())
      .update(`${nonce}.${ts}.${diff}.${targetPercent}`)
      .digest("hex")
      .slice(0, 16);
  }

  issueChallenge(): AuthChallengeResponse {
    if (!this.isEnabled()) {
      return { active: false };
    }
    const nonce = crypto.randomBytes(12).toString("hex");
    const ts = Math.floor(Date.now() / 1000);
    const difficulty = this.getDifficulty();
    // 滑块目标位落在轨道 56% ~ 86% 之间，既有明显拖动距离又不会顶死右端
    const targetPercent = 56 + crypto.randomInt(31);
    const sig = this.sign(nonce, ts, difficulty, targetPercent);
    return {
      active: true,
      challenge: `${nonce}.${ts}.${difficulty}.${targetPercent}.${sig}`,
      difficulty,
      targetPercent,
      ttl: CHALLENGE_TTL_SEC,
    };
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
    // 顺手清理过期项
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

  async verifyProof(proof: AuthChallengeProof): Promise<void> {
    if (!this.isEnabled()) return;

    const challenge = (proof.challenge ?? "").trim();
    const powSolution = proof.powSolution !== undefined ? String(proof.powSolution).trim() : "";

    if (!challenge || !powSolution) {
      this.reject("请先完成滑块与安全验证后再提交");
    }

    const parts = challenge.split(".");
    if (parts.length !== 5) {
      this.reject("安全验证格式错误，请刷新重试");
    }

    const [nonce, tsStr, diffStr, targetStr, sig] = parts;
    const ts = Number(tsStr);
    const diff = Number(diffStr);
    const targetPercent = Number(targetStr);
    if (
      !nonce ||
      !Number.isInteger(ts) ||
      !Number.isInteger(diff) ||
      !Number.isInteger(targetPercent)
    ) {
      this.reject("安全验证参数无效，请刷新重试");
    }

    // 1) HMAC 签名校验
    const expectedSig = this.sign(nonce, ts, diff, targetPercent);
    if (!safeEqualHex(sig, expectedSig)) {
      this.reject("安全验证签名无效，请刷新重试");
    }

    // 2) 有效期校验
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - ts > CHALLENGE_TTL_SEC || ts - nowSec > 30) {
      this.reject("安全验证已过期，请重新滑动验证");
    }

    // 3) 难度下限校验
    if (diff < MIN_DIFFICULTY) {
      this.reject("安全验证难度不合法");
    }

    // 4) 工作量证明（PoW）校验
    const digest = crypto
      .createHash("sha256")
      .update(`${challenge}:${powSolution}`)
      .digest();
    if (leadingZeroBits(digest) < diff) {
      this.reject("工作量证明校验未通过，请重试");
    }

    // 5) 滑块位置与人机行为特征校验
    const sliderPercent = Number(proof.sliderPercent);
    const sliderDurationMs = Number(proof.sliderDurationMs);
    const sliderMoves = Number(proof.sliderMoves);

    if (
      !Number.isFinite(sliderPercent) ||
      Math.abs(sliderPercent - targetPercent) > SLIDER_TOLERANCE
    ) {
      this.reject("滑块位置未对齐，请重新滑动验证");
    }
    if (
      !Number.isFinite(sliderDurationMs) ||
      sliderDurationMs < 150 ||
      sliderDurationMs > 60_000
    ) {
      this.reject("滑动速度异常，请重新拖动滑块");
    }
    if (!Number.isFinite(sliderMoves) || sliderMoves < 4) {
      this.reject("未检测到有效拖动轨迹，请手动拖动滑块");
    }

    // 6) 一次性防重放（所有校验通过后再消费 nonce）
    const fresh = await this.markUsedOnce(nonce);
    if (!fresh) {
      this.reject("安全验证已失效，请重新滑动验证");
    }
  }
}
