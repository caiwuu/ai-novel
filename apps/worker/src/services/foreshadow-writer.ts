/**
 * plant_foreshadow 的落库side：把「刚埋进正文的那条伏笔」建成 Foreshadow 行。
 *
 * 为什么要单独一次 LLM 调用：
 * plant_foreshadow 是流式纯文本改写，提示词还明确禁止模型输出「伏笔指向：…」这类标记
 * （标记会被一起写进正文）。所以改写完成后，正文里确实多了个伏笔，但没有任何结构化信息。
 * 结果是作者以为埋了、伏笔库里没有、foreshadow_lost 也追不到它。
 *
 * 这里用一次很小的 JSON 调用（原文 + 改写后，只让它命名）补上这个缺口。
 * 命名失败不影响改写本身——正文已经写好了，伏笔没入库只是少一条追踪记录。
 */
import { z } from "zod";
import { getPrisma } from "../db";
import { ulid } from "ulid";
import { runJsonLLMWithRetry } from "../processors/ai-task.processor";

const NamedForeshadowSchema = z.object({
  title: z.string().min(2).max(30),
  description: z.string().min(8).max(160),
  importance: z.number().int().min(1).max(3),
});

export interface PlantedForeshadow {
  id: string;
  title: string;
  description: string;
  importance: number;
}

export async function recordPlantedForeshadow(args: {
  userId: string;
  chapterId: string;
  originalText: string;
  rewrittenText: string;
}): Promise<PlantedForeshadow | null> {
  const prisma = getPrisma();
  const chapter = await prisma.chapter.findUnique({
    where: { id: args.chapterId },
    select: { id: true, workId: true, number: true, title: true },
  });
  if (!chapter) return null;

  const built = {
    system: `你是网文伏笔登记员。下面给你同一段正文的改写前后两版，改写的目的是「埋一个伏笔」。
请找出**改写后新增的那个伏笔**，给它登记一条档案。

要求：
1. title 2-12 字，名词性短语，用正文里的原词（如「母亲的旧纸条」），不要写成一句话。
2. description 一句话说清两件事：正文里埋的是什么细节 + 将来可以怎么引爆。
3. importance：3=能牵动主线 2=支线或人物关系 1=氛围与质感。一段改写里通常给 1 或 2。
4. 只登记**新增**的那一个。改写前就有的细节不算。

仅返回 JSON：{ "title": "...", "description": "...", "importance": 1|2|3 }`,
    user: `【改写前】
${args.originalText}

【改写后】
${args.rewrittenText}

仅返回 JSON。`,
    temperature: 0.3,
    maxTokens: 400,
    responseFormatKind: "json_schema" as const,
    jsonSchemaName: "PlantedForeshadow",
    jsonSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "description", "importance"],
      properties: {
        title: { type: "string", minLength: 2, maxLength: 30 },
        description: { type: "string", minLength: 8, maxLength: 160 },
        importance: { type: "integer", minimum: 1, maximum: 3 },
      },
    },
  };

  let parsed: z.infer<typeof NamedForeshadowSchema>;
  try {
    const r = await runJsonLLMWithRetry<z.infer<typeof NamedForeshadowSchema>>(
      built,
      NamedForeshadowSchema as never,
      "请只返回 title / description / importance 三个字段。仅返回 JSON。",
    );
    parsed = r.parsed;
  } catch {
    return null;
  }

  const id = `fs_${ulid()}`;
  await prisma.foreshadow.create({
    data: {
      id,
      workId: chapter.workId,
      userId: args.userId,
      title: parsed.title,
      description: parsed.description,
      importance: parsed.importance,
      // 刚写进正文 = 已埋下，待回收
      status: "active",
      plantedAt: chapter.id,
    },
  });
  // 关联表：让 chapter_digest 的「已知关联伏笔」和 foreshadow_lost 的
  // 「最近一次推进」都能看到这条线（api 端 ForeshadowsService 走同样的逻辑）
  await prisma.chapterForeshadow
    .create({
      data: { chapterId: chapter.id, foreshadowId: id, role: "plant" },
    })
    .catch(() => {});

  return {
    id,
    title: parsed.title,
    description: parsed.description,
    importance: parsed.importance,
  };
}
