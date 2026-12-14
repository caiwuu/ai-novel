import type { PrismaService } from "../../prisma/prisma.service";

/**
 * M3 遗留补全：维护「本章相关人物 / 世界规则」两张关联表。
 *
 * 这两张表（CharacterAppearance / WorldEntryChapter）此前没有任何生产方，
 * RightPanel 的"本章相关"与 ContextBuilder 的角色/规则注入永远走兜底
 * （hero/heroine/villain 前 3 + pinned 规则），导致切章不变、与正文无关。
 *
 * 策略：纯文本匹配（零 LLM 成本，毫秒级）——
 *   - 角色：name + aliases 在 plainText 中出现即命中，count = 出现次数
 *   - 规则：WorldEntry.title 出现即命中，source = "auto"
 *   - 名字长度 < 2 的不参与（单字会大量误匹配）
 *
 * 触发点：
 *   1. 保存正文（plainText 变化）时 fire-and-forget
 *   2. GET /chapters/:id/context 惰性回填（存量章节第一次查看即生效）
 */
export async function refreshChapterLinks(
  prisma: PrismaService,
  workId: string,
  chapterId: string,
  plainText: string,
): Promise<void> {
  const plain = plainText ?? "";
  const [chars, entries] = await Promise.all([
    prisma.character.findMany({
      where: { workId },
      select: { id: true, name: true, aliases: true },
    }),
    prisma.worldEntry.findMany({
      where: { workId },
      select: { id: true, title: true },
    }),
  ]);

  const countOf = (needle: string): number => {
    if (!needle || needle.length < 2) return 0;
    return plain.split(needle).length - 1;
  };

  const charHits = chars
    .map((c) => {
      const names = [c.name, ...(c.aliases ?? [])];
      const count = names.reduce((sum, n) => sum + countOf(n), 0);
      return { characterId: c.id, count };
    })
    .filter((h) => h.count > 0);

  const entryHits = entries
    .map((e) => ({ entryId: e.id, count: countOf(e.title) }))
    .filter((h) => h.count > 0);

  await prisma.$transaction([
    // 全量重建该章的出场记录（无手动入口，重建安全）
    prisma.characterAppearance.deleteMany({ where: { chapterId } }),
    ...(charHits.length > 0
      ? [
          prisma.characterAppearance.createMany({
            data: charHits.map((h) => ({
              characterId: h.characterId,
              chapterId,
              count: h.count,
            })),
          }),
        ]
      : []),
    // 规则关联只重建 auto 来源，manual（用户手动关联，预留）保留
    prisma.worldEntryChapter.deleteMany({
      where: { chapterId, source: "auto" },
    }),
    ...(entryHits.length > 0
      ? [
          prisma.worldEntryChapter.createMany({
            data: entryHits.map((h) => ({
              entryId: h.entryId,
              chapterId,
              source: "auto",
            })),
            skipDuplicates: true,
          }),
        ]
      : []),
  ]);
}
