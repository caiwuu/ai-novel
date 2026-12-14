import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ERROR_CODES, type BackupImportResult } from "@ai-novel/shared";
import { PrismaService } from "../../prisma/prisma.service";
import { newId } from "../../common/ulid";
import { leadSceneId } from "../../common/scene-split";
import { syncScenes } from "../chapters/scene-sync";
import { refreshChapterLinks } from "../chapters/chapter-links";

/**
 * 备份格式。v1 = 最初的导出（无场景 / 伏笔关联），v2 起带 scenes 与 chapterForeshadows。
 * 导入端两版都认。
 */
export const BACKUP_VERSION = 2;

type Row = Record<string, unknown>;

export interface BackupPayload {
  meta?: { app?: string; version?: number };
  works?: Row[];
  volumes?: Row[];
  chapters?: Row[];
  scenes?: Row[];
  characters?: Row[];
  characterRelations?: Row[];
  worldEntries?: Row[];
  foreshadows?: Row[];
  chapterForeshadows?: Row[];
  inspirations?: Row[];
  materials?: Row[];
  settings?: Row | null;
}

const LIMITS = { works: 500, chapters: 20000, rows: 50000 };

/** 只保留模型真实存在的标量字段：新版本备份多出来的键、关系字段一律丢掉 */
function pick(row: Row, fields: Record<string, string>): Row {
  const out: Row = {};
  for (const k of Object.keys(fields)) if (k in row) out[k] = row[k];
  return out;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const arr = (v: unknown): Row[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Row[]) : []);

/** 把正文里 sceneBreak 节点携带的 sceneId 换成新 id（Scene.id 是全局主键，原样导入会与原作品冲突） */
function remapSceneIds(doc: unknown, map: Map<string, string>): unknown {
  if (!doc || typeof doc !== "object") return doc;
  const node = doc as { type?: string; attrs?: Row; content?: unknown[] };
  const next: Record<string, unknown> = { ...node };
  if (node.type === "sceneBreak" && node.attrs && typeof node.attrs.sceneId === "string") {
    const old = node.attrs.sceneId;
    if (!map.has(old)) map.set(old, newId("sc"));
    next.attrs = { ...node.attrs, sceneId: map.get(old) };
  }
  if (Array.isArray(node.content)) next.content = node.content.map((c) => remapSceneIds(c, map));
  return next;
}

@Injectable()
export class BackupService {
  private readonly log = new Logger("BackupService");
  constructor(private readonly prisma: PrismaService) {}

  async export(userId: string) {
    const p = this.prisma;
    const [works, volumes, chapters, scenes, characters, relations, worldEntries, foreshadows, chapterForeshadows, inspirations, materials, settings] =
      await Promise.all([
        p.work.findMany({ where: { userId } }),
        p.volume.findMany({ where: { work: { userId } } }),
        p.chapter.findMany({ where: { work: { userId } } }),
        p.scene.findMany({ where: { userId } }),
        p.character.findMany({ where: { userId } }),
        p.characterRelation.findMany({ where: { work: { userId } } }),
        p.worldEntry.findMany({ where: { userId } }),
        p.foreshadow.findMany({ where: { userId } }),
        p.chapterForeshadow.findMany({ where: { chapter: { work: { userId } } } }),
        p.inspirationItem.findMany({ where: { userId } }),
        p.materialItem.findMany({ where: { userId } }),
        p.userSettings.findUnique({ where: { userId } }),
      ]);
    return {
      meta: { app: "ai-novel-studio", version: BACKUP_VERSION, exportedAt: new Date().toISOString(), userId },
      works,
      volumes,
      chapters,
      scenes,
      characters,
      characterRelations: relations,
      worldEntries,
      foreshadows,
      chapterForeshadows,
      inspirations,
      materials,
      settings,
    };
  }

  /**
   * 以「副本」方式导入：所有记录换新 id，不覆盖、不合并任何现有数据。
   * 所以同一份备份导两次会得到两套作品——这是有意的：导入永远不会毁掉现有稿子。
   * 唯一例外是全局灵感 / 素材按 (kind,title,content) 去重，否则每导一次素材库就翻倍。
   * 已在回收站里的作品 / 卷 / 章不导入。
   */
  async import(userId: string, body: unknown): Promise<BackupImportResult> {
    const data = (body ?? {}) as BackupPayload;
    if (data.meta?.app !== "ai-novel-studio" || typeof data.meta?.version !== "number") {
      throw this.bad("这不是 AI 小说工坊导出的备份文件");
    }
    if (data.meta.version > BACKUP_VERSION) {
      throw this.bad(`备份版本 v${data.meta.version} 比当前程序支持的 v${BACKUP_VERSION} 新，请先升级`);
    }
    const works = arr(data.works).filter((w) => !w.deletedAt);
    const chaptersIn = arr(data.chapters);
    const total = Object.values(data).reduce<number>((n, v) => n + (Array.isArray(v) ? v.length : 0), 0);
    if (works.length > LIMITS.works || chaptersIn.length > LIMITS.chapters || total > LIMITS.rows) {
      throw this.bad("备份过大，单次最多导入 500 部作品 / 20000 章");
    }

    const workMap = new Map<string, string>();
    const volMap = new Map<string, string>();
    const chMap = new Map<string, string>();
    const charMap = new Map<string, string>();
    const fsMap = new Map<string, string>();
    const sceneMap = new Map<string, string>();
    const importedChapters: { id: string; workId: string; doc: unknown; plainText: string }[] = [];
    const result: BackupImportResult = {
      works: 0, chapters: 0, characters: 0, worldEntries: 0, foreshadows: 0,
      relations: 0, inspirations: 0, materials: 0, skipped: 0, settingsApplied: false, workIds: [],
    };

    await this.prisma.$transaction(
      async (tx) => {
        const existingTitles = new Set(
          (await tx.work.findMany({ where: { userId, deletedAt: null }, select: { title: true } })).map((w) => w.title),
        );

        for (const w of works) {
          const old = str(w.id);
          if (!old) { result.skipped++; continue; }
          const id = newId("w");
          let title = str(w.title) ?? "未命名作品";
          // 同名时加后缀，免得列表里出现两本分不清的「星陨之时」
          if (existingTitles.has(title)) title = `${title}（导入）`;
          existingTitles.add(title);
          await tx.work.create({
            data: { ...pick(w, Prisma.WorkScalarFieldEnum), id, userId, title, deletedAt: null } as Prisma.WorkUncheckedCreateInput,
          });
          workMap.set(old, id);
          result.workIds.push(id);
          result.works++;
        }

        for (const v of arr(data.volumes)) {
          const wid = workMap.get(String(v.workId));
          if (!wid || v.deletedAt) { result.skipped++; continue; }
          const id = newId("v");
          await tx.volume.create({ data: { ...pick(v, Prisma.VolumeScalarFieldEnum), id, workId: wid } as Prisma.VolumeUncheckedCreateInput });
          volMap.set(String(v.id), id);
        }

        for (const c of chaptersIn) {
          const wid = workMap.get(String(c.workId));
          const vid = volMap.get(String(c.volumeId));
          if (!wid || !vid || c.deletedAt) { result.skipped++; continue; }
          const id = newId("c");
          const doc = c.contentJson ? remapSceneIds(c.contentJson, sceneMap) : c.contentJson;
          await tx.chapter.create({
            data: {
              ...pick(c, Prisma.ChapterScalarFieldEnum),
              id, workId: wid, volumeId: vid,
              contentJson: (doc ?? Prisma.DbNull) as Prisma.InputJsonValue,
              version: 1,
            } as Prisma.ChapterUncheckedCreateInput,
          });
          chMap.set(String(c.id), id);
          sceneMap.set(leadSceneId(String(c.id)), leadSceneId(id));
          importedChapters.push({ id, workId: wid, doc, plainText: typeof c.plainText === "string" ? c.plainText : "" });
          result.chapters++;
        }

        for (const ch of arr(data.characters)) {
          const wid = workMap.get(String(ch.workId));
          if (!wid) { result.skipped++; continue; }
          const id = newId("ch");
          await tx.character.create({ data: { ...pick(ch, Prisma.CharacterScalarFieldEnum), id, workId: wid, userId } as Prisma.CharacterUncheckedCreateInput });
          charMap.set(String(ch.id), id);
          result.characters++;
        }

        for (const r of arr(data.characterRelations)) {
          const wid = workMap.get(String(r.workId));
          const from = charMap.get(String(r.fromId));
          const to = charMap.get(String(r.toId));
          if (!wid || !from || !to) { result.skipped++; continue; }
          await tx.characterRelation.create({
            data: { ...pick(r, Prisma.CharacterRelationScalarFieldEnum), id: newId("rel"), workId: wid, fromId: from, toId: to } as Prisma.CharacterRelationUncheckedCreateInput,
          });
          result.relations++;
        }

        for (const e of arr(data.worldEntries)) {
          const wid = workMap.get(String(e.workId));
          if (!wid) { result.skipped++; continue; }
          await tx.worldEntry.create({ data: { ...pick(e, Prisma.WorldEntryScalarFieldEnum), id: newId("we"), workId: wid, userId } as Prisma.WorldEntryUncheckedCreateInput });
          result.worldEntries++;
        }

        for (const f of arr(data.foreshadows)) {
          const wid = workMap.get(String(f.workId));
          if (!wid) { result.skipped++; continue; }
          const id = newId("fs");
          await tx.foreshadow.create({
            data: {
              ...pick(f, Prisma.ForeshadowScalarFieldEnum),
              id, workId: wid, userId,
              plantedAt: chMap.get(String(f.plantedAt)) ?? null,
              resolvedAt: chMap.get(String(f.resolvedAt)) ?? null,
            } as Prisma.ForeshadowUncheckedCreateInput,
          });
          fsMap.set(String(f.id), id);
          result.foreshadows++;
        }

        for (const l of arr(data.chapterForeshadows)) {
          const chapterId = chMap.get(String(l.chapterId));
          const foreshadowId = fsMap.get(String(l.foreshadowId));
          if (!chapterId || !foreshadowId) continue;
          await tx.chapterForeshadow.create({
            data: { ...pick(l, Prisma.ChapterForeshadowScalarFieldEnum), chapterId, foreshadowId } as Prisma.ChapterForeshadowUncheckedCreateInput,
          });
        }

        // 全局（workId=null）条目按内容去重；绑定作品的条目跟着作品走，不会和现有数据重复
        const dedupeKey = (r: Row) => `${r.kind}\u0000${r.title}\u0000${r.content}`;
        const [haveIns, haveMat] = await Promise.all([
          tx.inspirationItem.findMany({ where: { userId, workId: null }, select: { kind: true, title: true, content: true } }),
          tx.materialItem.findMany({ where: { userId, workId: null }, select: { kind: true, title: true, content: true } }),
        ]);
        const insKeys = new Set(haveIns.map((r) => dedupeKey(r as Row)));
        const matKeys = new Set(haveMat.map((r) => dedupeKey(r as Row)));

        for (const i of arr(data.inspirations)) {
          const wid = i.workId ? workMap.get(String(i.workId)) : null;
          if (i.workId && !wid) { result.skipped++; continue; }
          if (!wid) {
            if (insKeys.has(dedupeKey(i))) { result.skipped++; continue; }
            insKeys.add(dedupeKey(i));
          }
          const used = Array.isArray(i.usedInChapterIds)
            ? (i.usedInChapterIds as unknown[]).map((x) => chMap.get(String(x))).filter((x): x is string => !!x)
            : [];
          await tx.inspirationItem.create({
            data: { ...pick(i, Prisma.InspirationItemScalarFieldEnum), id: newId("ins"), userId, workId: wid, sourceTaskId: null, usedInChapterIds: used } as Prisma.InspirationItemUncheckedCreateInput,
          });
          result.inspirations++;
        }

        for (const m of arr(data.materials)) {
          const wid = m.workId ? workMap.get(String(m.workId)) : null;
          if (m.workId && !wid) { result.skipped++; continue; }
          if (!wid) {
            if (matKeys.has(dedupeKey(m))) { result.skipped++; continue; }
            matKeys.add(dedupeKey(m));
          }
          await tx.materialItem.create({
            data: { ...pick(m, Prisma.MaterialItemScalarFieldEnum), id: newId("mat"), userId, workId: wid } as Prisma.MaterialItemUncheckedCreateInput,
          });
          result.materials++;
        }

        // 设置只在当前账号还没有设置时套用——导入不该悄悄改掉作者现在的偏好
        if (data.settings && typeof data.settings === "object") {
          const has = await tx.userSettings.findUnique({ where: { userId }, select: { userId: true } });
          if (!has) {
            await tx.userSettings.create({
              data: { ...pick(data.settings, Prisma.UserSettingsScalarFieldEnum), userId } as Prisma.UserSettingsUncheckedCreateInput,
            });
            result.settingsApplied = true;
          }
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    );

    // 派生数据（场景行 / 出场关联）在事务外补：失败不影响稿子本身，下次保存或查看上下文会自愈
    for (const c of importedChapters) {
      try {
        await syncScenes(this.prisma, { chapterId: c.id, workId: c.workId, userId, doc: c.doc as never });
        await refreshChapterLinks(this.prisma, c.workId, c.id, c.plainText);
      } catch (e) {
        this.log.warn(`post-import derive failed for ${c.id}: ${(e as Error).message}`);
      }
    }
    // 作者填的场景元信息（地点 / 时间 / 视角 / 目标）按新 id 回填
    for (const s of arr(data.scenes)) {
      const newSceneId = sceneMap.get(String(s.id));
      if (!newSceneId) continue;
      const pov = s.povCharacterId ? (charMap.get(String(s.povCharacterId)) ?? null) : null;
      await this.prisma.scene
        .updateMany({
          where: { id: newSceneId },
          data: {
            goal: str(s.goal), location: str(s.location), storyTime: str(s.storyTime),
            outcome: str(s.outcome), povCharacterId: pov,
            ...(str(s.title) ? { title: str(s.title)! } : {}),
          },
        })
        .catch((e: Error) => this.log.warn(`scene meta ${newSceneId}: ${e.message}`));
    }
    return result;
  }

  private bad(message: string) {
    return new BadRequestException({ error: { code: ERROR_CODES.BACKUP_INVALID, message } });
  }
}
