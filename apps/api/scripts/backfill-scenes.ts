/**
 * 存量章节的场景回填。
 *
 * Scene 行是在 `PATCH /chapters/:id`（正文保存）时从 contentJson 派生的。
 * 场景层上线之前写的章从没走过这条路径，所以一条 Scene 都没有。
 * 上下文注入那边能优雅退化（currentScene = null），但大纲的场景视图会把它们
 * 显示成一片空的「拖到这里」，看着像坏了。
 *
 * 这里给每一章补上：没有 sceneBreak 的章 = 单场（前导场，id 为 `${chapterId}__lead`）。
 * 幂等：已有场景的章会被重新同步成"文档当前的样子"，不会重复建行。
 *
 *   pnpm --filter @ai-novel/api exec ts-node --transpile-only scripts/backfill-scenes.ts
 */
import { PrismaClient } from "@prisma/client";
import type { ProseMirrorDoc } from "@ai-novel/shared";
import { syncScenes } from "../src/modules/chapters/scene-sync";

const prisma = new PrismaClient();

async function main() {
  const chapters = await prisma.chapter.findMany({
    where: { deletedAt: null },
    select: {
      id: true,
      workId: true,
      number: true,
      contentJson: true,
      work: { select: { userId: true } },
    },
    orderBy: { number: "asc" },
  });

  let created = 0;
  let failed = 0;
  for (const ch of chapters) {
    try {
      const r = await syncScenes(prisma, {
        chapterId: ch.id,
        workId: ch.workId,
        userId: ch.work.userId,
        doc: (ch.contentJson as ProseMirrorDoc | null) ?? null,
      });
      created += r.scenes;
    } catch (e) {
      failed += 1;
      console.warn(`第${ch.number}章 (${ch.id}) 同步失败：${String(e)}`);
    }
  }

  const total = await prisma.scene.count();
  console.log(
    [
      `章节总数      ${chapters.length}`,
      `本次同步出场景 ${created}${failed ? `（${failed} 章失败）` : ""}`,
      `Scene 表总行数 ${total}`,
    ].join("\n"),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
