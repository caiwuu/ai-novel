import type { LLMChatResult } from "./llm-client";

/**
 * §16.10 简化版价格表（µUSD per 1k token）。
 * M6 多租户化时迁到 LLMPricing 表。
 */
const PRICE_TABLE: Record<string, { in: number; out: number }> = {
  "deepseek-chat": { in: 0.27, out: 1.1 },
  "deepseek-v4-flash": { in: 0.07, out: 0.42 }, // 当前 deepseek-chat 实际路由的快速版
  "deepseek-reasoner": { in: 0.55, out: 2.19 },
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
  "gpt-4o": { in: 2.5, out: 10.0 },
  "gpt-4.1-mini": { in: 0.4, out: 1.6 },
  "qwen-max": { in: 0.4, out: 1.2 },
  "qwen-plus": { in: 0.08, out: 0.24 },
  "moonshot-v1-32k": { in: 0.6, out: 2.4 },
};

export function estimateCost(res: LLMChatResult): number {
  const p = PRICE_TABLE[res.modelUsed] ?? { in: 0.5, out: 2.0 };
  return Math.round(res.promptTokens * p.in + res.completionTokens * p.out);
}
