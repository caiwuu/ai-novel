/**
 * rewrite / polish 共用的上下文渲染。
 *
 * 原先两个文件各维护一份几乎相同的 commonHeader，加字段时很容易只改一边
 * （实际已经发生过：rewrite 的角色行漏掉了 intro，只有 polish_ooc 自己补回来）。
 * 这里统一成一份，差异用 options 表达。
 */
import type { RewriteContext } from "../services/rewrite-context";

export interface StoryHeaderOptions {
  /** 是否渲染未回收伏笔（rewrite 需要，polish 默认不需要——润色不该动伏笔） */
  withForeshadows?: boolean;
}

export function buildStoryHeader(
  ctx: RewriteContext,
  opts: StoryHeaderOptions = {},
): string {
  const blocks = [
    `《${ctx.workTitle}》第${ctx.chapter.number}章 · ${ctx.chapter.title}`,
    `本章目标：${ctx.chapter.goal || "（未设）"}`,
    volumeBlock(ctx),
    `故事五字段（主线内核）：\n${coreBlock(ctx)}`,
    `主要角色：\n${charactersBlock(ctx)}`,
    relationsBlock(ctx),
    `涉及规则：\n${rulesBlock(ctx)}`,
    opts.withForeshadows ? foreshadowBlock(ctx) : "",
  ].filter(Boolean);
  return blocks.join("\n\n");
}

function coreBlock(ctx: RewriteContext): string {
  return [
    `- 主角欲望：${ctx.workCore.desire || "（未提供）"}`,
    `- 外部阻碍：${ctx.workCore.obstacle || "（未提供）"}`,
    `- 内心缺陷：${ctx.workCore.flaw || "（未提供）"}`,
    `- 核心冲突：${ctx.workCore.conflict || "（未提供）"}`,
    `- 失败代价：${ctx.workCore.cost || "（未提供）"}`,
  ].join("\n");
}

/** 当前卷 = 主线定位，让改写/润色不脱离本卷要完成的戏剧任务。 */
function volumeBlock(ctx: RewriteContext): string {
  const v = ctx.volume;
  if (!v) return "";
  return `当前卷（主线定位）：${v.title}｜本章是本卷第 ${v.chapterIndex} / ${v.chapterCount} 章
${v.description ? `本卷要完成的戏剧任务：${v.description}` : "（本卷未写定位）"}`;
}

/** 角色卡：name + roleType + intro + 动机 + 缺陷，别名一并给（改对白要用称呼）。 */
function charactersBlock(ctx: RewriteContext): string {
  if (ctx.characters.length === 0) return "  - （无）";
  return ctx.characters
    .map((c) => {
      const head = `  - ${c.name}（${c.roleType}${
        c.aliases.length ? "，又名 " + c.aliases.slice(0, 3).join("/") : ""
      }）`;
      const detail = [
        c.intro ? `身份：${c.intro}` : null,
        c.desire ? `动机：${c.desire}` : null,
        c.flaw ? `缺陷：${c.flaw}` : null,
      ].filter(Boolean);
      return detail.length ? `${head}\n      ${detail.join("；")}` : head;
    })
    .join("\n");
}

/**
 * 人物关系（含暗线）。这块此前从未进过任何 prompt，
 * 而"谁欠谁的、谁瞒着谁"恰恰是对白改写最需要的信息。
 */
function relationsBlock(ctx: RewriteContext): string {
  if (ctx.relations.length === 0) return "";
  const line = (r: RewriteContext["relations"][number]) =>
    `  - ${r.fromName} → ${r.toName}：${r.type}${r.note ? "（" + r.note + "）" : ""}`;
  const open = ctx.relations.filter((r) => r.visible);
  const hidden = ctx.relations.filter((r) => !r.visible);
  const parts = ["在场人物关系："];
  if (open.length) parts.push(open.map(line).join("\n"));
  if (hidden.length) {
    parts.push(
      "【暗线·读者尚不知情】只能写成潜台词、迟疑、回避或言外之意，绝不许在本段挑明：\n" +
        hidden.map(line).join("\n"),
    );
  }
  return parts.join("\n");
}

/** 禁忌条目要显式标红线，结构化条款比 summary 更可判定。 */
function rulesBlock(ctx: RewriteContext): string {
  if (ctx.worldRules.length === 0) return "  - （无）";
  return ctx.worldRules
    .map((r) => {
      const head = `  - ${r.forbidden ? "【禁忌·不可违反】" : ""}${r.title}：${r.summary || ""}`;
      return r.rules.length ? `${head}\n      条款：${r.rules.join("；")}` : head;
    })
    .join("\n");
}

function foreshadowBlock(ctx: RewriteContext): string {
  if (ctx.openForeshadows.length === 0) return "";
  return (
    "未回收伏笔（可呼应、可加深，但不要在本段揭晓）：\n" +
    ctx.openForeshadows
      .map(
        (f) =>
          `  - ${f.title}（重要度 ${f.importance}）${f.description ? "：" + f.description : ""}`,
      )
      .join("\n")
  );
}

/** rewrite / polish 共用的设定纪律，跟正文文风红线分开写，便于各自取用。 */
export const SETTING_DISCIPLINE = `
【设定纪律】
- 标了【禁忌·不可违反】的规则是硬红线，改写后的文本不能突破它。
- 标为【暗线】的人物关系读者尚不知情，只能体现为潜台词，不许点破。
- 不要改变人物的称呼方式（谁叫谁什么），那是关系亲疏的信号。
- 场景、地点、时间、在场者与原文保持一致，不要顺手换场景或增删在场人物。`;
