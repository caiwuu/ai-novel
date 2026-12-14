/**
 * 保存正文时把 Scene 表同步成"文档当前的样子"。
 *
 * 单向：contentJson → Scene。Scene 行永远不会反过来改正文。
 * 这样边界不可能和正文脱节——分隔符是文档里的真实节点，作者怎么改都跟着走。
 *
 * 元信息（goal / povCharacterId / location / storyTime / outcome）是作者填的，
 * 同步时必须保留：只更新派生字段（order / plainText / wordCount / title）。
 */
import type { PrismaClient } from "@prisma/client";
import type { ProseMirrorDoc } from "@ai-novel/shared";
import { countWords } from "../../common/prosemirror";
import { splitScenes } from "../../common/scene-split";
import { getWordCountMode } from "../../common/word-count-mode";

type Db = Pick<PrismaClient, "scene" | "userSettings">;

export async function syncScenes(
  prisma: Db,
  args: {
    chapterId: string;
    workId: string;
    userId: string;
    doc: ProseMirrorDoc | null;
  },
): Promise<{ scenes: number }> {
  const segments = splitScenes(args.doc, args.chapterId);
  const mode = await getWordCountMode(prisma, args.userId);
  const existing = await prisma.scene.findMany({
    where: { chapterId: args.chapterId },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((s) => s.id));
  const keptIds = new Set(segments.map((s) => s.sceneId));

  // 分隔符被删掉的场景：连同作者填的元信息一起消失。
  // 这是符合直觉的——那一场不存在了。要保留就得先把分隔符加回来（撤销即可）。
  const stale = [...existingIds].filter((id) => !keptIds.has(id));
  if (stale.length) {
    await prisma.scene.deleteMany({ where: { id: { in: stale } } });
  }

  for (const seg of segments) {
    const derived = {
      order: seg.order,
      plainText: seg.plainText,
      wordCount: countWords(seg.plainText, mode),
    };
    if (existingIds.has(seg.sceneId)) {
      await prisma.scene.update({
        where: { id: seg.sceneId },
        data: {
          ...derived,
          // 正文里的分隔符自带标题时以它为准；作者没写就不覆盖已有标题
          ...(seg.title ? { title: seg.title } : {}),
        },
      });
    } else {
      await prisma.scene.create({
        data: {
          id: seg.sceneId,
          chapterId: args.chapterId,
          workId: args.workId,
          userId: args.userId,
          title: seg.title,
          ...derived,
        },
      });
    }
  }

  return { scenes: segments.length };
}
