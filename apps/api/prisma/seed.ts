import { createHash } from "node:crypto";
/**
 * Seed: local 用户 + 演示作品《星陨之时》（章节 / 角色 / 世界设定 / 伏笔）+ 今日创作数据
 *
 * 内容全部来自 ./demo-novel.ts。以前正文是一个 12 句的句库在 25 章之间轮换，
 * 每章 300 字、前后章摘要几乎相同，而正文里戏份最重的人物根本不在角色表里；
 * 现在每章有自己的事件，角色 / 设定 / 伏笔与正文一一对得上。
 *
 * 重复执行幂等：
 * - user/local 用 upsert
 * - work 通过 (userId, title) 查重
 * - chapter 通过 (workId, number) 查重
 * - usageDaily 用 upsert
 *
 * 跑法：
 *   pnpm --filter @ai-novel/api prisma:seed
 */
import { PrismaClient } from "@prisma/client";
import { ulid } from "ulid";
import {
  DEMO_CHAPTERS,
  DEMO_CHARACTERS,
  DEMO_FORESHADOWS,
  DEMO_WORLD_ENTRIES,
  type DemoChapter,
} from "./demo-novel";

const prisma = new PrismaClient();

const LOCAL_USER_ID = "local";

/**
 * 重建演示作品：把《星陨之时》的章节正文强制换成当前 demo-novel.ts 的内容，
 * 并删掉多出来的旧章。默认关闭——删数据不该发生在 `pnpm seed` 的默认路径上。
 *
 *   SEED_RESET_DEMO=1 pnpm seed
 */
const RESET_DEMO = process.env.SEED_RESET_DEMO === "1";
const DEMO_TITLE = "星陨之时";

const COVER_COLOR = "#8b87c7";
const COVER_ICON = "mountain";

const VOLUME_TITLE = "卷一·星辰落尘";
/** 演示内容只写到 14 章，卷目标定 24 章，进度条才读得通 */
const VOLUME_TARGET_CHAPTERS = 24;

function todayKeyCST(d = new Date()): string {
  const local = new Date(d.getTime() + 8 * 60 * 60_000);
  return local.toISOString().slice(0, 10);
}

/** 把 demo-novel 的段落数组转成 ProseMirror 文档 + 纯文本 + 真实字数 */
function buildChapterProse(ch: DemoChapter): {
  doc: { type: string; content: unknown[] };
  plain: string;
  words: number;
} | null {
  if (ch.paragraphs.length === 0) return null;
  const plain = ch.paragraphs.join("\n");
  return {
    doc: {
      type: "doc",
      content: ch.paragraphs.map((t) => ({
        type: "paragraph",
        content: [{ type: "text", text: t }],
      })),
    },
    plain,
    // 与 common/prosemirror.ts 同口径：只数汉字
    words: (plain.match(/[\u4E00-\u9FFF]/g) || []).length,
  };
}

async function main() {
  // 1) local user
  const user = await prisma.user.upsert({
    where: { id: LOCAL_USER_ID },
    update: {},
    create: {
      id: LOCAL_USER_ID,
      email: "local@ai-novel.local",
      displayName: "本地作者",
      plan: "pro",
      emailVerifiedAt: new Date(),
    },
  });
  console.log(`[seed] user: ${user.id} (${user.displayName})`);

  // 2) demo work
  const existing = await prisma.work.findFirst({
    where: { userId: LOCAL_USER_ID, title: DEMO_TITLE, deletedAt: null },
  });

  let workId: string;
  let volumeId: string;

  if (existing) {
    workId = existing.id;
    const vol = await prisma.volume.findFirst({ where: { workId, order: 1 } });
    if (vol) {
      volumeId = vol.id;
      // 上一版把卷一的目标写成 60 章，而演示内容只有 14 章，
      // 侧栏「14/60章」看着像坑了一半没填
      if (vol.targetChapters !== VOLUME_TARGET_CHAPTERS) {
        await prisma.volume.update({
          where: { id: vol.id },
          data: { targetChapters: VOLUME_TARGET_CHAPTERS },
        });
      }
    } else {
      volumeId = (
        await prisma.volume.create({
          data: {
            id: `v_${ulid()}`,
            workId,
            title: VOLUME_TITLE,
            order: 1,
            targetChapters: VOLUME_TARGET_CHAPTERS,
          },
        })
      ).id;
    }
    // 旧版本把演示作品标成了玄幻；作者没改过（仍是旧值）才纠正
    await prisma.work.updateMany({
      where: { id: workId, genre: "xuanhuan" },
      data: { genre: "mystery", tags: ["古风悬疑", "群像", "成长"] },
    });
    console.log(`[seed] reuse work: ${workId}`);
  } else {
    const work = await prisma.work.create({
      data: {
        id: `w_${ulid()}`,
        userId: LOCAL_USER_ID,
        title: DEMO_TITLE,
        // 正文是古风悬疑（落星 / 火案 / 门籍），不是修炼升级的玄幻；
        // 全文体检按题材判断节奏，标错题材会让慢热章节被当成「节奏低谷」
        genre: "mystery",
        style: "literary",
        targetWords: 200_000,
        coverColor: COVER_COLOR,
        coverIcon: COVER_ICON,
        tags: ["古风悬疑", "群像", "成长"],
        coreDesire: "找出母亲死亡的真相",
        coreObstacle: "王府势力 + 自身身世带来的禁忌",
        coreFlaw: "对沈澜的盲目信任",
        coreConflict: "亲情与真相二选一",
        coreCost: "亲手割断一段不能放下的关系",
        status: "writing",
      },
    });
    const vol = await prisma.volume.create({
      data: { id: `v_${ulid()}`, workId: work.id, title: VOLUME_TITLE, order: 1, targetChapters: VOLUME_TARGET_CHAPTERS },
    });
    workId = work.id;
    volumeId = vol.id;
    console.log(`[seed] new work: ${workId}`);
  }

  // 3) chapters — 正文由 buildChapterProse 生成，字数 = 真实统计
  //    （draft 章保持无正文，与 status 语义一致）
  let upserted = 0;
  let backfilled = 0;
  let hashRepaired = 0;
  for (const ch of DEMO_CHAPTERS) {
    const withProse = ch.status !== "draft";
    const prose = withProse ? buildChapterProse(ch) : null;
    const existed = await prisma.chapter.findFirst({
      where: { workId, number: ch.number },
    });
    if (existed) {
      // 存量库：老 seed 的正文是句库轮换出来的（每章 300 字、章与章雷同），要换成新正文。
      //
      // 默认只换作者没碰过的（version 还是初始值）——演示作品上万一有人真写了东西，
      // 那是他的稿子。但演示库常被 AI 任务改过 version，于是老正文换不掉；
      // 需要彻底重建时用 SEED_RESET_DEMO=1 显式声明，不把删数据放在默认路径上。
      const replaceable = RESET_DEMO || existed.version <= 1;
      // 新版把这一章定义成草稿，但库里还留着上一版的正文 → 清空，
      // 否则界面上会出现"草稿"状态却有几百字正文的自相矛盾
      if (!withProse && replaceable && existed.plainText) {
        await prisma.chapter.update({
          where: { id: existed.id },
          data: {
            title: ch.title,
            summary: ch.summary ?? null,
            goal: ch.goal ?? null,
            flags: ch.flags,
            status: ch.status,
            contentJson: undefined,
            plainText: null,
            wordCount: 0,
            summaryHash: null,
            digest: null,
            digestHash: null,
            contentHash: null,
            analyzedHash: null,
          },
        });
        backfilled += 1;
        continue;
      }
      if (withProse && prose && replaceable && existed.plainText !== prose.plain) {
        await prisma.chapter.update({
          where: { id: existed.id },
          data: {
            title: ch.title,
            summary: ch.summary ?? null,
            goal: ch.goal ?? null,
            flags: ch.flags,
            status: ch.status,
            contentJson: prose.doc as never,
            plainText: prose.plain,
            wordCount: prose.words,
            // 正文换了，派生信息全部作废，让它重新生成而不是显示上一版的。
            // digest 本身也要清：只清 digestHash 而留着旧 digest，全书体检会读着旧稿的摘要报问题
            // （实测 13 章都在描述已经不存在的「火塘 / 银羽毛」情节）。
            // summary 是和正文一起写进来的，二者对应，所以 summaryHash 直接记成新正文的 hash。
            contentHash: hashPlain(prose.plain),
            summaryHash: ch.summary ? hashPlain(prose.plain) : null,
            digest: null,
            digestHash: null,
            analyzedHash: null,
          },
        });
        backfilled += 1;
      } else if (withProse && existed.plainText && existed.contentHash == null) {
        // 修复：正文已是新版、但从没记过 hash 的章（旧版 seed 写入的）。
        // 补 contentHash；摘要仍是 seed 原文就认它是新的；digest 没有对应记录，作废重算。
        const h = hashPlain(existed.plainText);
        await prisma.chapter.update({
          where: { id: existed.id },
          data: {
            contentHash: h,
            ...(existed.summary && existed.summary === ch.summary ? { summaryHash: h } : {}),
            ...(existed.digestHash == null ? { digest: null, analyzedHash: null } : {}),
          },
        });
        hashRepaired += 1;
      }
      continue;
    }
    await prisma.chapter.create({
      data: {
        id: `c_${ulid()}`,
        workId,
        volumeId,
        order: ch.number,
        number: ch.number,
        title: ch.title,
        status: ch.status,
        flags: ch.flags,
        goal: ch.goal,
        wordCount: prose?.words ?? 0,
        summary: ch.summary,
        contentJson: (prose?.doc ?? undefined) as never,
        plainText: prose?.plain ?? null,
        contentHash: prose ? hashPlain(prose.plain) : null,
        summaryHash: prose && ch.summary ? hashPlain(prose.plain) : null,
      },
    });
    upserted += 1;
  }
  console.log(
    `[seed] chapters new: ${upserted} / refreshed prose: ${backfilled} / hash repaired: ${hashRepaired} / total: ${DEMO_CHAPTERS.length}`,
  );

  // 3.2) 清掉上一版演示数据留下的多余章节。
  //
  // 老 seed 铺了 25 章句库轮换的正文，新版只有 DEMO_CHAPTERS 这些。多出来的那些
  // 留着就是一堆读不通的填充章。只删作者没碰过的（version <= 1）——
  // 万一有人在演示作品上真写了东西，那是他的稿子。
  const maxNumber = Math.max(...DEMO_CHAPTERS.map((c) => c.number));
  const stale = await prisma.chapter.findMany({
    where: { workId, number: { gt: maxNumber }, deletedAt: null },
    select: { id: true, version: true, number: true },
  });
  const removable = stale
    .filter((c) => RESET_DEMO || c.version <= 1)
    .map((c) => c.id);
  if (removable.length > 0) {
    await prisma.chapter.deleteMany({ where: { id: { in: removable } } });
  }
  const kept = stale.length - removable.length;
  if (stale.length > 0) {
    console.log(
      `[seed] stale chapters removed: ${removable.length}` +
        (kept > 0
          ? ` (kept ${kept} edited by author; SEED_RESET_DEMO=1 to force)`
          : ""),
    );
  }

  // 3.4) 正文换过（重建或删了多余章）时，旧的体检报告与问题描述的是另一份稿子：
  // 「基于 25 章」「伏笔已 23 章未推进（当前写到第 26 章）」这种结论会直接误导。
  if (RESET_DEMO || removable.length > 0) {
    const [r, i] = await prisma.$transaction([
      prisma.analysisReport.deleteMany({ where: { workId } }),
      prisma.consistencyIssue.deleteMany({ where: { workId } }),
    ]);
    if (r.count + i.count > 0) {
      console.log(`[seed] stale analysis cleared: ${r.count} reports, ${i.count} issues`);
    }
  }

  // 3.5) 角色 / 世界设定 / 伏笔
  //
  // 以前这三样 seed 根本不建，于是演示作品里躺着一批与正文毫不相干的角色，
  // 右栏「本章出场人物」永远只认得出主角一个，「角色活跃度」图表是空的。
  const chapterIdByNumber = new Map<number, string>(
    (
      await prisma.chapter.findMany({
        where: { workId },
        select: { id: true, number: true },
      })
    ).map((c) => [c.number, c.id]),
  );

  // 上一版演示作品里躺着一批与正文毫不相干的角色（柳拂衣 / 燕无咎 / 孟婆…），
  // 正文里一次都没出现过，右栏「本章出场人物」因此永远只认得出主角一个。
  // 没有任何出场记录的才删——有记录说明作者真在用。
  const demoNames = new Set(DEMO_CHARACTERS.map((c) => c.name));
  const orphanChars = await prisma.character.findMany({
    where: { workId, name: { notIn: [...demoNames] } },
    select: { id: true, name: true, _count: { select: { appearances: true } } },
  });
  const dropChars = orphanChars.filter((c) => c._count.appearances === 0);
  if (dropChars.length > 0) {
    await prisma.character.deleteMany({
      where: { id: { in: dropChars.map((c) => c.id) } },
    });
    console.log(
      `[seed] stale characters removed: ${dropChars.map((c) => c.name).join("、")}`,
    );
  }

  let charN = 0;
  for (const c of DEMO_CHARACTERS) {
    const hit = await prisma.character.findFirst({
      where: { workId, name: c.name },
    });
    if (hit) {
      // 同名角色是上一版留下的空壳（小满被标成 other、没有简介），把定义补齐
      await prisma.character.update({
        where: { id: hit.id },
        data: {
          roleType: c.roleType,
          aliases: c.aliases,
          intro: c.intro,
          desire: c.desire,
          flaw: c.flaw,
        },
      });
      continue;
    }
    await prisma.character.create({
      data: {
        id: `chr_${ulid()}`,
        workId,
        userId: LOCAL_USER_ID,
        name: c.name,
        aliases: c.aliases,
        roleType: c.roleType,
        intro: c.intro,
        desire: c.desire,
        flaw: c.flaw,
      },
    });
    charN += 1;
  }

  // 上一版演示作品的世界设定（血契铸魂 / 浮空岛链 / 幽都鬼市…）与新正文毫无关系，
  // /world 和右栏「本章相关设定」里列出来只会让人以为是 AI 乱编的。
  // 与角色同口径：没有任何章节关联的才删（有关联说明正文里真提到了）。
  const demoTitles = new Set(DEMO_WORLD_ENTRIES.map((w) => w.title));
  const orphanRules = await prisma.worldEntry.findMany({
    where: { workId, title: { notIn: [...demoTitles] } },
    select: { id: true, title: true, _count: { select: { chapters: true } } },
  });
  const dropRules = orphanRules.filter((r) => RESET_DEMO || r._count.chapters === 0);
  if (dropRules.length > 0) {
    await prisma.worldEntry.deleteMany({
      where: { id: { in: dropRules.map((r) => r.id) } },
    });
    console.log(
      `[seed] stale world entries removed: ${dropRules.map((r) => r.title).join("、")}`,
    );
  }

  let ruleN = 0;
  for (const w of DEMO_WORLD_ENTRIES) {
    const hit = await prisma.worldEntry.findFirst({
      where: { workId, title: w.title },
    });
    if (hit) {
      // 老版本建的条目没有年代；只补空的，不覆盖作者改过的
      if (w.timelineYear && !hit.timelineYear) {
        await prisma.worldEntry.update({ where: { id: hit.id }, data: { timelineYear: w.timelineYear } });
      }
      continue;
    }
    await prisma.worldEntry.create({
      data: {
        id: `we_${ulid()}`,
        workId,
        userId: LOCAL_USER_ID,
        title: w.title,
        category: w.category,
        summary: w.summary,
        desc: w.desc,
        forbidden: w.forbidden,
        pinned: w.pinned,
        timelineYear: w.timelineYear ?? null,
      },
    });
    ruleN += 1;
  }

  // 老 demo 留下的伏笔（「灯油溅入砖缝」这类）在新正文里根本没有对应情节，
  // 右栏「未回收伏笔」列出来只会让作者去找一段不存在的文字。
  const demoFore = new Set(DEMO_FORESHADOWS.map((f) => f.title));
  const orphanFore = await prisma.foreshadow.findMany({
    where: { workId, title: { notIn: [...demoFore] } },
    select: { id: true, title: true },
  });
  if (orphanFore.length > 0) {
    await prisma.foreshadow.deleteMany({
      where: { id: { in: orphanFore.map((f) => f.id) } },
    });
    console.log(
      `[seed] stale foreshadows removed: ${orphanFore.map((f) => f.title).join("、")}`,
    );
  }

  let foreN = 0;
  for (const f of DEMO_FORESHADOWS) {
    const hit = await prisma.foreshadow.findFirst({
      where: { workId, title: f.title },
    });
    if (hit) continue;
    const plantedAt = chapterIdByNumber.get(f.plantedAtChapter) ?? null;
    const resolvedAt = f.resolvedAtChapter
      ? (chapterIdByNumber.get(f.resolvedAtChapter) ?? null)
      : null;
    const created = await prisma.foreshadow.create({
      data: {
        id: `fs_${ulid()}`,
        workId,
        userId: LOCAL_USER_ID,
        title: f.title,
        description: f.description,
        importance: f.importance,
        status: f.status,
        plantedAt,
        resolvedAt,
      },
    });
    // 关联表要一起写：全书体检的「伏笔失联」靠它算间隔，
    // 只写 plantedAt 而不写这张表，报出来的就是"已 N 章未推进（最近一次在第 0 章）"
    for (const [chapterId, role] of [
      [plantedAt, "plant"],
      [resolvedAt, "resolve"],
    ] as const) {
      if (!chapterId) continue;
      await prisma.chapterForeshadow.create({
        data: { chapterId, foreshadowId: created.id, role },
      });
    }
    foreN += 1;
  }
  console.log(
    `[seed] characters: +${charN} / world entries: +${ruleN} / foreshadows: +${foreN}`,
  );

  // 4) today usage
  const day = todayKeyCST();
  await prisma.usageDaily.upsert({
    where: { userId_day: { userId: LOCAL_USER_ID, day } },
    update: {},
    create: {
      userId: LOCAL_USER_ID,
      day,
      wordsWritten: 1920,
      minutesActive: 78,
      aiCalls: 6,
      chaptersDone: 0,
      hourly: Array.from({ length: 24 }, (_, h) => ({
        h,
        w: h === 9 ? 600 : h === 10 ? 820 : h === 11 ? 500 : 0,
      })),
    },
  });
  console.log(`[seed] today usage upserted: ${day}`);

  // 5) settings
  await prisma.userSettings.upsert({
    where: { userId: LOCAL_USER_ID },
    update: {},
    create: { userId: LOCAL_USER_ID },
  });

  console.log("[seed] done");
}

main()
  .catch((e) => {
    console.error("[seed] failed:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

/** 与 api chapters.service.hashPlainText 同算法（sha256 前 16 位） */
function hashPlain(plain: string): string {
  return createHash("sha256").update(plain).digest("hex").slice(0, 16);
}

