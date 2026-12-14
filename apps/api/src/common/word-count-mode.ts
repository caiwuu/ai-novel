import type { PrismaClient } from "@prisma/client";
import { countWords, type WordCountMode } from "./prosemirror";

/**
 * 每个用户的字数口径（UserSettings.wordCountMode）。
 * 每次保存正文都要用，所以做一层 60s 内存缓存；设置变更时显式失效。
 */
const cache = new Map<string, { mode: WordCountMode; at: number }>();
const TTL = 60_000;

export function normalizeMode(raw: string | null | undefined): WordCountMode {
  return raw === "char" ? "char" : "cjk_strict";
}

export async function getWordCountMode(
  prisma: Pick<PrismaClient, "userSettings">,
  userId: string,
): Promise<WordCountMode> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < TTL) return hit.mode;
  const row = await prisma.userSettings.findUnique({
    where: { userId },
    select: { wordCountMode: true },
  });
  const mode = normalizeMode(row?.wordCountMode);
  cache.set(userId, { mode, at: Date.now() });
  return mode;
}

export function invalidateWordCountMode(userId: string) {
  cache.delete(userId);
}

/**
 * 口径切换后把该用户全部章节 / 场景按新口径重算。
 * 不重算的话「全书字数」会是新旧两种口径的混合，比哪一种都更误导。
 * plainText 已落库，这里不碰正文与 version（不会触发乐观锁冲突）。
 */
export async function recountAll(
  prisma: Pick<PrismaClient, "chapter" | "scene">,
  userId: string,
  mode: WordCountMode,
): Promise<number> {
  const chapters = await prisma.chapter.findMany({
    where: { work: { userId } },
    select: { id: true, plainText: true, wordCount: true },
  });
  let changed = 0;
  for (const c of chapters) {
    const n = countWords(c.plainText ?? "", mode);
    if (n !== c.wordCount) {
      await prisma.chapter.update({ where: { id: c.id }, data: { wordCount: n } });
      changed++;
    }
  }
  const scenes = await prisma.scene.findMany({
    where: { userId },
    select: { id: true, plainText: true, wordCount: true },
  });
  for (const s of scenes) {
    const n = countWords(s.plainText ?? "", mode);
    if (n !== s.wordCount) await prisma.scene.update({ where: { id: s.id }, data: { wordCount: n } });
  }
  return changed;
}
