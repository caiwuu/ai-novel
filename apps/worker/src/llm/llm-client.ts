import { llmThinkingField, parseLlmExtraHeaders } from "@ai-novel/shared";
import OpenAI from "openai";
import { env } from "../env";

export interface LLMChatRequest {
  model?: string;
  messages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
  }>;
  temperature?: number;
  maxTokens?: number;
  /** 以下三个来自用户设置，未设置时不下发，交给服务端默认 */
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  /**
   * 'text' 或 OpenAI 兼容的 json_schema 强约束。
   * 上游不支持 json_schema 时调用方自行回退到 'text' + 解析。
   */
  responseFormat?:
    | "text"
    | { type: "json_schema"; name: string; schema: object };
  signal?: AbortSignal;
}

export interface LLMChatResult {
  content: string;
  promptTokens: number;
  completionTokens: number;
  modelUsed: string;
  finishReason: string;
}

/**
 * §16.5 OpenAI 兼容协议 LLM 客户端。
 * 通过 baseURL 切换 OpenAI / DeepSeek / 通义 / Moonshot / OpenRouter / Ollama / vLLM …
 */
export class OpenAICompatibleClient {
  private client: OpenAI;
  private defaultModel: string;

  constructor(opts?: { baseURL?: string; apiKey?: string; defaultModel?: string }) {
    const baseURL = opts?.baseURL ?? env.LLM_BASE_URL;
    const apiKey = opts?.apiKey ?? env.LLM_API_KEY;
    this.defaultModel = opts?.defaultModel ?? env.LLM_DEFAULT_MODEL;
    this.client = new OpenAI({
      baseURL,
      apiKey: apiKey || "missing",
      timeout: env.LLM_TIMEOUT_MS,
      defaultHeaders: parseLlmExtraHeaders(env.LLM_EXTRA_HEADERS, `ses_ainovel_worker_${process.pid}`),
    });
    this.thinking = llmThinkingField(env.LLM_THINKING);
  }

  private thinking: ReturnType<typeof llmThinkingField>;

  async chat(req: LLMChatRequest): Promise<LLMChatResult> {
    const res = await this.client.chat.completions.create(
      {
        model: req.model ?? this.defaultModel,
        messages: req.messages,
        temperature: req.temperature ?? 0.7,
        max_tokens: req.maxTokens,
        ...this.samplingFields(req),
        response_format: this.toOpenAIResponseFormat(req.responseFormat),
        ...(this.thinking as object),
        stream: false,
      },
      { signal: req.signal },
    );
    const choice = res.choices[0];
    return {
      content: choice?.message?.content ?? "",
      promptTokens: res.usage?.prompt_tokens ?? 0,
      completionTokens: res.usage?.completion_tokens ?? 0,
      modelUsed: res.model ?? req.model ?? this.defaultModel,
      finishReason: choice?.finish_reason ?? "stop",
    };
  }

  /**
   * §17.6 流式：每收到一个 delta 调一次 `onDelta`。
   * 返回完整 content + token 用量（OpenAI 兼容流的最后一帧带 usage，DeepSeek 也带）。
   */
  async chatStream(
    req: LLMChatRequest,
    // 必须 await：onDelta（stream-throttle.push）里会做取消检测并抛
    // TaskCancelledError；fire-and-forget 会让异常变 unhandledRejection、流照跑
    onDelta: (delta: string) => void | Promise<void>,
  ): Promise<LLMChatResult> {
    const stream = await this.client.chat.completions.create(
      {
        model: req.model ?? this.defaultModel,
        messages: req.messages,
        temperature: req.temperature ?? 0.7,
        max_tokens: req.maxTokens,
        ...this.samplingFields(req),
        // 流式不带 response_format（多数 OpenAI 兼容 server 不支持联动）
        ...(this.thinking as object),
        stream: true,
        stream_options: { include_usage: true },
      },
      { signal: req.signal },
    );

    let content = "";
    let promptTokens = 0;
    let completionTokens = 0;
    let modelUsed = req.model ?? this.defaultModel;
    let finishReason = "stop";

    for await (const chunk of stream) {
      modelUsed = chunk.model || modelUsed;
      const choice = chunk.choices?.[0];
      const piece = choice?.delta?.content ?? "";
      if (piece) {
        content += piece;
        await onDelta(piece);
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (chunk.usage) {
        promptTokens = chunk.usage.prompt_tokens ?? promptTokens;
        completionTokens = chunk.usage.completion_tokens ?? completionTokens;
      }
    }

    return { content, promptTokens, completionTokens, modelUsed, finishReason };
  }

  /** 只在用户显式配置时下发，否则让服务端用自己的默认值。 */
  private samplingFields(req: LLMChatRequest) {
    return {
      ...(req.topP != null ? { top_p: req.topP } : {}),
      ...(req.frequencyPenalty ? { frequency_penalty: req.frequencyPenalty } : {}),
      ...(req.presencePenalty ? { presence_penalty: req.presencePenalty } : {}),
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

let cached: OpenAICompatibleClient | null = null;
export function getLLM(): OpenAICompatibleClient {
  if (!cached) cached = new OpenAICompatibleClient();
  return cached;
}
