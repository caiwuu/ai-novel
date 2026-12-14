import { ulid } from "ulid";
import { getPrisma } from "../db";
import { getFlowProducer, AI_TASKS_QUEUE } from "../queue";

export interface EnqueueOnboardSeedAllInput {
  userId: string;
  onboardingId: string;
}

export interface EnqueueOnboardSeedAllResult {
  parentTaskId: string;
  childTaskIds: {
    titles: string;
    worldSeed: string;
    characterSeed: string;
    threeAct: string;
    chapter1Outline: string;
  };
}

/**
 * §16.7.3 BullMQ Flow 串行编排：
 *   onboard_seed_all (parent)
 *   ├── onboard_titles                                  // 独立分支
 *   └── onboard_chapter1_outline                        // 串行链
 *        └── onboard_three_act
 *             └── onboard_character_seed
 *                  └── onboard_world_seed
 *
 * BullMQ FlowProducer 语义：children 全部完成后父 job 才会被 process。
 * 所以最深的 world_seed 最先跑。chapter1_outline 在父 root 之前最后跑。
 */
export async function enqueueOnboardSeedAll(
  input: EnqueueOnboardSeedAllInput,
): Promise<EnqueueOnboardSeedAllResult> {
  const prisma = getPrisma();

  const id = (prefix: string) => `t_${ulid()}` + `_${prefix}`;
  const parentId = id("parent");
  const titlesId = id("ttl");
  const worldSeedId = id("wld");
  const characterSeedId = id("chr");
  const threeActId = id("3a");
  const chapter1Id = id("c1");

  // 1. 创建 6 行 AITask
  await prisma.$transaction([
    prisma.aITask.create({
      data: {
        id: parentId,
        userId: input.userId,
        type: "onboard_seed_all",
        category: "onboarding",
        status: "pending",
        input: { onboardingId: input.onboardingId },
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
        input: { onboardingId: input.onboardingId },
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
        input: { onboardingId: input.onboardingId },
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
        input: { onboardingId: input.onboardingId },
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
        input: { onboardingId: input.onboardingId },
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
        input: { onboardingId: input.onboardingId },
        refKind: "onboarding",
        refId: input.onboardingId,
      },
    }),
  ]);

  // 2. BullMQ Flow 串行编排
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
