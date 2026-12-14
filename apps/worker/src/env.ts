import "dotenv/config";

function required(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`Missing env: ${key}`);
  return v;
}

function optional(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

function int(key: string, fallback: number): number {
  const v = process.env[key];
  if (!v) return fallback;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`Env ${key} must be number, got ${v}`);
  return n;
}

export const env = {
  DATABASE_URL: required("DATABASE_URL"),
  REDIS_URL: optional("REDIS_URL", "redis://localhost:6379"),

  LLM_BASE_URL: optional("LLM_BASE_URL", "https://api.deepseek.com/v1"),
  LLM_API_KEY: process.env.LLM_API_KEY ?? "",
  LLM_DEFAULT_MODEL: optional("LLM_DEFAULT_MODEL", "deepseek-chat"),
  LLM_TIMEOUT_MS: int("LLM_TIMEOUT_MS", 90_000),
  /** 网关要求的额外请求头（JSON），见 shared/llm-config.ts */
  LLM_EXTRA_HEADERS: process.env.LLM_EXTRA_HEADERS ?? "",
  /** off | on | 不设：推理模型的思考开关 */
  LLM_THINKING: process.env.LLM_THINKING ?? "",

  WORKER_CONCURRENCY: int("WORKER_CONCURRENCY", 4),

  // 单机模式调试期允许跑 mock LLM（绕开真实调用）
  LLM_MOCK: process.env.LLM_MOCK === "1",
};
