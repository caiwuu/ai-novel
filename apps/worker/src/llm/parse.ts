import type { z } from "zod";
import { ERROR_CODES } from "@ai-novel/shared";

export class OutputInvalidError extends Error {
  readonly code = ERROR_CODES.AI_OUTPUT_INVALID;
  readonly issues: unknown;
  readonly raw: string;
  constructor(message: string, issues: unknown, raw: string) {
    super(message);
    this.name = "OutputInvalidError";
    this.issues = issues;
    this.raw = raw;
  }
}

/**
 * §16.5 解析 LLM 文本输出 → JSON → zod 校验。
 * 任何一步失败都抛 OutputInvalidError，由 processor 决定是否重试。
 */
export function parseAndValidate<T>(
  raw: string,
  schema: z.ZodType<T>,
): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    // 容错：有些模型会用 ```json ... ``` 包裹
    const m = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (m) {
      try {
        parsed = JSON.parse(m[1].trim());
      } catch {
        throw new OutputInvalidError("output is not valid JSON", e, raw);
      }
    } else {
      throw new OutputInvalidError("output is not valid JSON", e, raw);
    }
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new OutputInvalidError(
      "output failed zod validation",
      result.error.issues,
      raw,
    );
  }
  return result.data;
}
