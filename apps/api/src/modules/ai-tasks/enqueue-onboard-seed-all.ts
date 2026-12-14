import { ulid } from "ulid";
import { PrismaService } from "../../prisma/prisma.service";
import { AI_TASKS_QUEUE, getFlowProducer } from "./queue";
import type { OnboardingGenerateResponse } from "@ai-novel/shared";
import type { QuotaService } from "../quota/quota.service";

/**
 * 与 apps/worker/src/processors/onboard-seed-all.flow.ts 等价但供 API 进程使用。
 * worker 包不被 API 依赖，避免 ts-node 跨 rootDir 问题。
 *
 * 配额计费策略（M6.3）：
 *   onboarding 一次启动会拉起 5 个 LLM 子任务，但前置 quota 只检查一次（用 "onboarding"），
 *   每个子任务在 worker 成功后还是会单独 +1。这样保证：
 *     - 用户启动前如果 onboarding 已超额，整次拒绝（避免起了头又卡在中间）
 *     - 真实计费按子任务数算，跟上游 LLM 账单一致
 */
export async function enqueueOnboardSeedAll(
  prisma: PrismaService,
  input: { userId: string; onboardingId: string },
  /** §10.5 saas 模式必传；single 模式可省略 */
  quota?: QuotaService,
): Promise<OnboardingGenerateResponse> {
  if (quota) await quota.assertCanCall(input.userId, "onboarding");
  const id = (suffix: string) => `t_${ulid()}_${suffix}`;
  const parentId = id("parent");
  const titlesId = id("ttl");
  const worldSeedId = id("wld");
  const characterSeedId = id("chr");
  const threeActId = id("3a");
  const chapter1Id = id("c1");

  const baseInput = { onboardingId: input.onboardingId };
  await prisma.$transaction([
    prisma.aITask.create({
      data: {
        id: parentId,
        userId: input.userId,
        type: "onboard_seed_all",
        category: "onboarding",
        status: "pending",
        input: baseInput,
        refKind: "onboarding",
        refId: input.onboardingId,
      },
    }),
    prisma.aITask.create({
      data: {
        id: titlesId,
        userId: input.userId,
        type: "onboard_titles",
        category: "onboarding",
        status: "pending",
        parentTaskId: parentId,
        input: baseInput,
        refKind: "onboarding",
        refId: input.onboardingId,
      },
    }),
    prisma.aITask.create({
      data: {
        id: worldSeedId,
        userId: input.userId,
        type: "onboard_world_seed",
        category: "onboarding",
        status: "pending",
        parentTaskId: parentId,
        input: baseInput,
        refKind: "onboarding",
        refId: input.onboardingId,
      },
    }),
    prisma.aITask.create({
      data: {
        id: characterSeedId,
        userId: input.userId,
        type: "onboard_character_seed",
        category: "onboarding",
        status: "pending",
        parentTaskId: parentId,
        input: baseInput,
        refKind: "onboarding",
        refId: input.onboardingId,
      },
    }),
    prisma.aITask.create({
      data: {
        id: threeActId,
        userId: input.userId,
        type: "onboard_three_act",
        category: "onboarding",
        status: "pending",
        parentTaskId: parentId,
        input: baseInput,
        refKind: "onboarding",
        refId: input.onboardingId,
      },
    }),
    prisma.aITask.create({
      data: {
        id: chapter1Id,
        userId: input.userId,
        type: "onboard_chapter1_outline",
        category: "onboarding",
        status: "pending",
        parentTaskId: parentId,
        input: baseInput,
        refKind: "onboarding",
        refId: input.onboardingId,
      },
    }),
  ]);

  await getFlowProducer().add({
    name: "onboard_seed_all",
    queueName: AI_TASKS_QUEUE,
    data: { taskId: parentId },
    children: [
      {
        name: "onboard_titles",
        queueName: AI_TASKS_QUEUE,
        data: { taskId: titlesId },
      },
      {
        name: "onboard_chapter1_outline",
        queueName: AI_TASKS_QUEUE,
        data: { taskId: chapter1Id },
        children: [
          {
            name: "onboard_three_act",
            queueName: AI_TASKS_QUEUE,
            data: { taskId: threeActId },
            children: [
              {
                name: "onboard_character_seed",
                queueName: AI_TASKS_QUEUE,
                data: { taskId: characterSeedId },
                children: [
                  {
                    name: "onboard_world_seed",
                    queueName: AI_TASKS_QUEUE,
                    data: { taskId: worldSeedId },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });

  return {
    parentTaskId: parentId,
    childTaskIds: {
      titles: titlesId,
      worldSeed: worldSeedId,
      characterSeed: characterSeedId,
      threeAct: threeActId,
      chapter1Outline: chapter1Id,
    },
  };
}
