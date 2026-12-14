import type {
  CharacterDraft,
  WorldEntryDraft,
} from "@ai-novel/shared";

/**
 * §16.6 PromptComposer 上下文与 builder 接口。
 */
export interface OnboardingContext {
  onboardingId: string;
  oneLiner: string;
  genre: string | null;
  tags: string[];
  style: string | null;
  core: {
    desire: string | null;
    obstacle: string | null;
    flaw: string | null;
    conflict: string | null;
    cost: string | null;
  };
  // 串行任务的上游产物（按需注入）
  generatedRules?: WorldEntryDraft[];
  generatedChars?: CharacterDraft[];
  generatedOutline?: {
    act1: string;
    act2: string;
    act3: string;
    act1Title?: string;
    act2Title?: string;
    act3Title?: string;
  };
}

export interface PromptBuildResult {
  system: string;
  user: string;
  /** 'json_schema' 时调用方读 §16.6 schemas 表传给 LLMClient */
  responseFormatKind: "text" | "json_schema";
  jsonSchemaName?: string;
  jsonSchema?: object;
  temperature: number;
  maxTokens: number;
  /**
   * 以下三个不由 builder 决定，而是 applySampling 按用户设置注入。
   * builder 里不要设置它们。
   */
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
}

export interface PromptBuilder<Ctx = OnboardingContext> {
  build(ctx: Ctx): PromptBuildResult;
}
