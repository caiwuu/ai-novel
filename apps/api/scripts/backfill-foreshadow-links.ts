/**
 * 存量回填：Foreshadow.plantedAt / resolvedAt → ChapterForeshadow。
 *
 * ChapterForeshadow 从建库起就没有生产方，导致：
 *   - chapter_digest 提示词里「已知关联伏笔」永远是「（无）」
 *   - writeForeshadowLost 算出的「最近一次推进」恒为第 0 章，
 *     书一过第 8 章所有 active 伏笔全部误报，过 15 章全部 high
 *
 * 新写入路径已在 ForeshadowsService.syncChapterLinks 里补上，这个脚本处理历史数据。
 * 幂等：重复跑不会产生重复行（主键是 chapterId+foreshadowId+role）。
 *
 *   pnpm --filter @ai-novel/api exec ts-node --transpile-only scripts/backfill-foreshadow-links.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const fores = await prisma.foreshadow.findMany({
    select: {
      id: true,
      workId: true,
      title: true,
      plantedAt: true,
      resolvedAt: true,
    },
  });

  const wanted: Array<{ chapterId: string; foreshadowId: string; role: string }> =
    [];
  for (const f of fores) {
    if (f.plantedAt)
      wanted.push({ chapterId: f.plantedAt, foreshadowId: f.id, role: "plant" });
    if (f.resolvedAt)
      wanted.push({
        chapterId: f.resolvedAt,
        foreshadowId: f.id,
        role: "resolve",
      });
  }

  if (wanted.length === 0) {
    console.log(`伏笔 ${fores.length} 条，其中带章节定位的 0 条，无需回填。`);
    return;
  }

  // plantedAt 里存的可能是已删章节，甚至是别的作品的章节 id，先校验
  const chapters = await prisma.chapter.findMany({
    where: { id: { in: [...new Set(wanted.map((w) => w.chapterId))] } },
    select: { id: true, workId: true, deletedAt: true },
  });
  const chapterById = new Map(chapters.map((c) => [c.id, c]));
  const foreById = new Map(fores.map((f) => [f.id, f]));

  const valid = wanted.filter((w) => {
    const ch = chapterById.get(w.chapterId);
    const fs = foreById.get(w.foreshadowId);
    return !!ch && ch.deletedAt === null && !!fs && ch.workId === fs.workId;
  });
  const skipped = wanted.length - valid.length;

  const before = await prisma.chapterForeshadow.count();
  const res = await prisma.chapterForeshadow.createMany({
    data: valid,
    skipDuplicates: true,
  });
  const after = await prisma.chapterForeshadow.count();

  console.log(
    [
      `伏笔总数        ${fores.length}`,
      `待回填链接      ${wanted.length}（plant + resolve）`,
      `章节校验后有效  ${valid.length}${skipped ? `（跳过 ${skipped} 条：章节已删 / 不属同一作品）` : ""}`,
      `本次新增        ${res.count}`,
      `关联表总行数    ${before} → ${after}`,
    ].join("\n"),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
