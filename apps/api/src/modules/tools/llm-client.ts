/**
 * Tools 模块专用的轻量 LLM 客户端（API 端，不依赖 worker 进程）。
 *
 * 与 apps/worker/src/llm/llm-client.ts 功能相同但更简：
 *  - 只支持非流式 chat（Tools 都是一次性 JSON 输出）
 *  - 不支持 onDelta 流式回调
 *  - mock 不基于业务 type，直接由 caller 提供 stub
 */
import { llmThinkingField, parseLlmExtraHeaders } from "@ai-novel/shared";
import OpenAI from "openai";

export interface LLMChatRequest {
  model?: string;
  messages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
  }>;
  temperature?: number;
  maxTokens?: number;
  /** 用户设置里的采样参数；未设置时不下发 */
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  responseFormat?:
    | "text"
    | { type: "json_schema"; name: string; schema: object };
}

export interface LLMChatResult {
  content: string;
  promptTokens: number;
  completionTokens: number;
  modelUsed: string;
  finishReason: string;
}

export interface LLMConfig {
  baseURL: string;
  apiKey: string;
  defaultModel: string;
  timeoutMs: number;
  extraHeaders?: string;
  thinking?: string;
}

export class ToolsLLMClient {
  private client: OpenAI;
  private defaultModel: string;

  constructor(cfg: LLMConfig) {
    this.defaultModel = cfg.defaultModel;
    this.client = new OpenAI({
      baseURL: cfg.baseURL,
      apiKey: cfg.apiKey || "missing",
      timeout: cfg.timeoutMs,
      defaultHeaders: parseLlmExtraHeaders(cfg.extraHeaders, `ses_ainovel_api_${process.pid}`),
    });
    this.thinking = llmThinkingField(cfg.thinking);
  }

  private thinking: ReturnType<typeof llmThinkingField>;

  async chat(req: LLMChatRequest): Promise<LLMChatResult> {
    const res = await this.client.chat.completions.create({
      model: req.model ?? this.defaultModel,
      messages: req.messages,
      temperature: req.temperature ?? 0.7,
      max_tokens: req.maxTokens,
      // 只在用户显式配置时下发，否则交给服务端默认
      ...(req.topP != null ? { top_p: req.topP } : {}),
      ...(req.frequencyPenalty ? { frequency_penalty: req.frequencyPenalty } : {}),
      ...(req.presencePenalty ? { presence_penalty: req.presencePenalty } : {}),
      response_format: this.toOpenAIResponseFormat(req.responseFormat),
      ...(this.thinking as object),
      stream: false,
    });
    const choice = res.choices[0];
    return {
      content: choice?.message?.content ?? "",
      promptTokens: res.usage?.prompt_tokens ?? 0,
      completionTokens: res.usage?.completion_tokens ?? 0,
      modelUsed: res.model ?? req.model ?? this.defaultModel,
      finishReason: choice?.finish_reason ?? "stop",
    };
  }

  private toOpenAIResponseFormat(rf: LLMChatRequest["responseFormat"]) {
    if (!rf || rf === "text") return undefined;
    return {
      type: "json_schema" as const,
      json_schema: {
        name: rf.name,
        schema: rf.schema as Record<string, unknown>,
        strict: true,
      },
    };
  }
}

/** §16.10 简化定价表（µUSD per 1k token） */
const PRICE_TABLE: Record<string, { in: number; out: number }> = {
  "deepseek-chat": { in: 0.27, out: 1.1 },
  "deepseek-v4-flash": { in: 0.07, out: 0.42 },
  "deepseek-reasoner": { in: 0.55, out: 2.19 },
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
  "gpt-4o": { in: 2.5, out: 10.0 },
  "gpt-4.1-mini": { in: 0.4, out: 1.6 },
  "qwen-max": { in: 0.4, out: 1.2 },
  "qwen-plus": { in: 0.08, out: 0.24 },
};

export function estimateCost(res: LLMChatResult): number {
  const p = PRICE_TABLE[res.modelUsed] ?? { in: 0.5, out: 2.0 };
  return Math.round(res.promptTokens * p.in + res.completionTokens * p.out);
}
