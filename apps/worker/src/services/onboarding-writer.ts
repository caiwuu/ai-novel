import { getPrisma } from "../db";
import type { OnboardingTaskType } from "../prompts/schemas";

/**
 * §16.7 把任务的解析结果写回 WorkOnboarding.generatedXxx。
 * 设计：依赖任务（character_seed / three_act / chapter1_outline）的 PromptComposer
 * 通过下次 loadOnboardingContext 读到这里写入的字段。
 */
export const onboardingWriter = {
  async write(
    onboardingId: string,
    type: OnboardingTaskType,
    parsed: unknown,
  ): Promise<void> {
    const data: Record<string, unknown> = { lastGeneratedAt: new Date() };
    switch (type) {
      case "onboard_titles": {
        const o = parsed as { titles: string[] };
        data.generatedTitles = o.titles;
        break;
      }
      case "onboard_world_seed": {
        // 拆 wrapper：DB 字段直接存 WorldEntryDraft[]
        const o = parsed as { rules: unknown[] };
        data.generatedRules = o.rules as never;
        break;
      }
      case "onboard_character_seed": {
        const o = parsed as { characters: unknown[] };
        data.generatedChars = o.characters as never;
        break;
      }
      case "onboard_three_act": {
        // act1/act2/act3 平铺存 JSON 对象
        data.generatedOutline = parsed as never;
        break;
      }
      case "onboard_chapter1_outline": {
        const o = parsed as { summary: string };
        data.generatedSummary = o.summary;
        break;
      }
    }
    await getPrisma().workOnboarding.update({
      where: { id: onboardingId },
      data,
    });
  },

  async markGenerationStatus(
    onboardingId: string,
    status: "pending" | "running" | "succeeded" | "failed",
    error?: string | null,
  ): Promise<void> {
    await getPrisma().workOnboarding.update({
      where: { id: onboardingId },
      data: {
        generationStatus: status,
        generationError: error ?? null,
      },
    });
  },
};
