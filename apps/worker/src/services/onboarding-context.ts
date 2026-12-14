import { genreLabel, styleLabel } from "@ai-novel/shared";
import { getPrisma } from "../db";
import type { OnboardingContext } from "../prompts/types";
import type { CharacterDraft, WorldEntryDraft } from "@ai-novel/shared";

/**
 * §16.6.2 加载 onboarding 草稿做 prompt 上下文。
 * 串行依赖（character_seed 用 generatedRules，three_act 用 rules + chars，
 * chapter1_outline 用 outline）通过读 generatedXxx 字段实现：
 * 父任务保证依赖任务完成（已写回草稿）后才会调度后续任务。
 */
export async function loadOnboardingContext(
  onboardingId: string,
): Promise<OnboardingContext> {
  const draft = await getPrisma().workOnboarding.findUnique({
    where: { id: onboardingId },
  });
  if (!draft) throw new Error(`onboarding ${onboardingId} not found`);

  return {
    onboardingId,
    oneLiner: draft.oneLiner ?? "",
    genre: genreLabel(draft.genre),
    tags: draft.labels ?? [],
    style: styleLabel(draft.style),
    core: {
      desire: draft.desire,
      obstacle: draft.obstacle,
      flaw: draft.flaw,
      conflict: draft.conflict,
      cost: draft.cost,
    },
    generatedRules: (draft.generatedRules as unknown as WorldEntryDraft[] | null) ?? undefined,
    generatedChars: (draft.generatedChars as unknown as CharacterDraft[] | null) ?? undefined,
    generatedOutline:
      (draft.generatedOutline as unknown as
        | { act1: string; act2: string; act3: string }
        | null) ?? undefined,
  };
}
