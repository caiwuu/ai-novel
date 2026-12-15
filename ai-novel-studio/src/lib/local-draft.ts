"use client";

/**
 * 本地草稿：每次改动都在浏览器里留一份，保存成功就清掉。
 *
 * 自动保存依赖网络：断网、服务器重启、浏览器崩溃、电脑没电时，
 * 最后几分钟写的字只在内存里，关掉就没了。码字软件最不能接受的就是丢字。
 * 这里把最近一次正文镜像到 localStorage；下次打开这一章时如果本地那份
 * 比服务器新、内容又不同，就提示作者恢复。
 */
import type { ProseMirrorDoc } from "@/lib/api";

const PREFIX = "ai-novel:draft:";
/** 单份草稿上限：localStorage 一般 5MB，超大章节放不下就不存（不影响正常保存） */
const MAX_BYTES = 2_000_000;

export interface LocalDraft {
  doc: ProseMirrorDoc;
  /** 本地写入时间（ms） */
  at: number;
}

export function saveLocalDraft(chapterId: string, doc: ProseMirrorDoc) {
  try {
    const raw = JSON.stringify({ doc, at: Date.now() } satisfies LocalDraft);
    if (raw.length > MAX_BYTES) return;
    window.localStorage.setItem(PREFIX + chapterId, raw);
  } catch {
    /* 配额满 / 隐私模式：放弃本地备份，正常保存不受影响 */
  }
}

export function readLocalDraft(chapterId: string): LocalDraft | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + chapterId);
    if (!raw) return null;
    const d = JSON.parse(raw) as LocalDraft;
    return d && d.doc && typeof d.at === "number" ? d : null;
  } catch {
    return null;
  }
}

export function clearLocalDraft(chapterId: string) {
  try {
    window.localStorage.removeItem(PREFIX + chapterId);
  } catch {
    /* ignore */
  }
}

/**
 * 打开章节时判断要不要提示恢复：本地那份比服务器版本新、且内容确实不同。
 * 内容相同（上次其实存上了）就顺手清掉。
 */
export function pendingLocalDraft(
  chapterId: string,
  serverDoc: ProseMirrorDoc | null | undefined,
  serverUpdatedAt: string,
): LocalDraft | null {
  const d = readLocalDraft(chapterId);
  if (!d) return null;
  const same = JSON.stringify(d.doc) === JSON.stringify(serverDoc ?? null);
  const newer = d.at > Date.parse(serverUpdatedAt);
  if (same || !newer) {
    clearLocalDraft(chapterId);
    return null;
  }
  return d;
}
