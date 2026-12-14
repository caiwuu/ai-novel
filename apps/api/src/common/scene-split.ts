/**
 * 按 `sceneBreak` 节点把章节正文切成场景段。
 *
 * 设计前提：**contentJson 是唯一真相**。
 * 场景边界是文档里的一个真实节点（`sceneBreak`，attrs.sceneId 携带稳定 id），
 * 不是字符偏移量——所以用户在正文里怎么增删改，边界都跟着文档走，永远不会漂。
 * Scene 表只是保存时从文档派生出来的索引 + 元信息旁挂。
 *
 * 边界情况：第一个 sceneBreak 之前的内容属于"前导场"，
 * 它没有对应节点，用 `${chapterId}__lead` 作为稳定 id。
 * 完全没有 sceneBreak 的章 = 只有前导场 = 单场，存量章因此无需任何迁移。
 */
import type { ProseMirrorDoc, ProseMirrorNode } from "@ai-novel/shared";
import { pmToPlainText } from "./prosemirror";

export const SCENE_BREAK_TYPE = "sceneBreak";

export function leadSceneId(chapterId: string): string {
  return `${chapterId}__lead`;
}

export interface SceneSegment {
  sceneId: string;
  order: number;
  /** 分隔节点上带的标题（作者可在正文里直接给这一场命名） */
  title: string | null;
  plainText: string;
  /** true = 前导场（第一个分隔符之前的内容） */
  isLead: boolean;
}

/**
 * 切场。返回值一定至少有一段（正文为空时返回一段空的前导场），
 * 这样"章 → 场"永远是一对多而不是一对零，下游不用到处判空。
 */
export function splitScenes(
  doc: ProseMirrorDoc | null | undefined,
  chapterId: string,
): SceneSegment[] {
  const top: ProseMirrorNode[] = doc?.content ?? [];

  // 只在顶层找分隔符：场景不能嵌在引用块或列表里，那样切出来的段落语义混乱
  const groups: Array<{
    sceneId: string;
    title: string | null;
    isLead: boolean;
    nodes: ProseMirrorNode[];
  }> = [{ sceneId: leadSceneId(chapterId), title: null, isLead: true, nodes: [] }];

  for (const node of top) {
    if (node?.type === SCENE_BREAK_TYPE) {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      const sceneId =
        typeof attrs.sceneId === "string" && attrs.sceneId.trim()
          ? attrs.sceneId
          : // 没带 id 的分隔符（手写 JSON / 老数据）按位置兜个稳定 id，
            // 免得每次保存都当成新场景重建
            `${chapterId}__s${groups.length}`;
      const title =
        typeof attrs.title === "string" && attrs.title.trim()
          ? attrs.title.trim().slice(0, 60)
          : null;
      groups.push({ sceneId, title, isLead: false, nodes: [] });
      continue;
    }
    groups[groups.length - 1].nodes.push(node);
  }

  // 前导场没有任何内容（作者习惯在正文最开头就插分隔符）时把它丢掉，
  // 否则场景列表永远挂着一个空的"第 1 场"
  const usable =
    groups.length > 1 && groups[0].nodes.length === 0
      ? groups.slice(1)
      : groups;

  return usable.map((g, i) => ({
    sceneId: g.sceneId,
    order: i,
    title: g.title,
    plainText: pmToPlainText({ type: "doc", content: g.nodes }),
    isLead: g.isLead,
  }));
}

/**
 * 节点级切场 —— 给"移动场景"用。
 *
 * 与 splitScenes 的区别：这里保留原始 ProseMirror 节点，切完还能原样拼回去。
 * `breakNode` 为 null 表示前导场（它没有对应的分隔节点）。
 */
export interface SceneNodeGroup {
  sceneId: string;
  breakNode: ProseMirrorNode | null;
  nodes: ProseMirrorNode[];
}

export function splitSceneNodes(
  doc: ProseMirrorDoc | null | undefined,
  chapterId: string,
): SceneNodeGroup[] {
  const top: ProseMirrorNode[] = doc?.content ?? [];
  const groups: SceneNodeGroup[] = [
    { sceneId: leadSceneId(chapterId), breakNode: null, nodes: [] },
  ];
  for (const node of top) {
    if (node?.type === SCENE_BREAK_TYPE) {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      const sceneId =
        typeof attrs.sceneId === "string" && attrs.sceneId.trim()
          ? attrs.sceneId
          : `${chapterId}__s${groups.length}`;
      groups.push({ sceneId, breakNode: node, nodes: [] });
      continue;
    }
    groups[groups.length - 1].nodes.push(node);
  }
  return groups[0].nodes.length === 0 && groups.length > 1
    ? groups.slice(1)
    : groups;
}

/**
 * 拼回文档。
 *
 * 关键点：如果第一组没有 breakNode（它原本是前导场），而它**不在**第一位，
 * 就必须给它补一个分隔节点，否则它会被前一组吞掉、两场合成一场。
 * 补的时候沿用它原来的 sceneId，这样 Scene 行连同作者填的元信息一起保住。
 */
export function joinSceneNodes(groups: SceneNodeGroup[]): ProseMirrorDoc {
  const content: ProseMirrorNode[] = [];
  groups.forEach((g, i) => {
    if (g.breakNode) {
      content.push(g.breakNode);
    } else if (i > 0) {
      content.push({
        type: SCENE_BREAK_TYPE,
        attrs: { sceneId: g.sceneId, title: null },
      } as ProseMirrorNode);
    }
    content.push(...g.nodes);
  });
  return { type: "doc", content };
}

/** 光标所在的场景下标。cursorOffset 是 plainText 偏移，与 pmToPlainText 同口径。 */
export function sceneIndexAtOffset(
  segments: SceneSegment[],
  cursorOffset: number,
): number {
  // 段与段之间在整章 plainText 里会有换行连接，这里按累计长度粗定位即可：
  // 差一两个字符不会跨场，跨场时说明光标确实落在下一场里
  let acc = 0;
  for (let i = 0; i < segments.length; i++) {
    acc += segments[i].plainText.length;
    if (cursorOffset <= acc) return i;
    acc += 1; // 段间连接符
  }
  return Math.max(0, segments.length - 1);
}
