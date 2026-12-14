/**
 * 场景分隔节点。
 *
 * 它是**文档里的真实节点**，不是字符偏移量——所以作者在正文里怎么增删改，
 * 场景边界都跟着文档走，永远不会漂。后端保存时按它切场（common/scene-split.ts），
 * `sceneId` 就是 Scene 表的主键。
 *
 * 用 atom 节点而不是 horizontalRule：需要挂 attrs（sceneId / title），
 * 而且要能在正文里显示这一场的名字。
 */
import { Node, mergeAttributes } from "@tiptap/core";

export interface SceneBreakOptions {
  HTMLAttributes: Record<string, unknown>;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    sceneBreak: {
      /** 在光标处插入一个场景分隔，自动生成稳定 sceneId */
      insertSceneBreak: (title?: string) => ReturnType;
    };
  }
}

/** 与后端 newId 无关，只要全局唯一且稳定即可 */
function newSceneId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `sc_${Date.now().toString(36)}${rand}`;
}

export const SceneBreak = Node.create<SceneBreakOptions>({
  name: "sceneBreak",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  addAttributes() {
    return {
      sceneId: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-scene-id"),
        renderHTML: (attrs) =>
          attrs.sceneId ? { "data-scene-id": attrs.sceneId } : {},
      },
      title: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-scene-title"),
        renderHTML: (attrs) =>
          attrs.title ? { "data-scene-title": attrs.title } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: "hr[data-scene-break]" }, { tag: "div[data-scene-break]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        "data-scene-break": "",
        class: "an-scene-break",
      }),
    ];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.className = "an-scene-break";
      dom.setAttribute("data-scene-break", "");
      const id = node.attrs.sceneId as string | null;
      if (id) dom.setAttribute("data-scene-id", id);
      const title = (node.attrs.title as string | null) ?? "";
      // contentEditable=false：这是个 atom，光标不该进去
      dom.contentEditable = "false";
      dom.innerHTML = `<span class="an-scene-break__line"></span><span class="an-scene-break__label">${
        title ? escapeHtml(title) : "◇ 场景分隔"
      }</span><span class="an-scene-break__line"></span>`;
      return { dom };
    };
  },

  addCommands() {
    return {
      insertSceneBreak:
        (title?: string) =>
        ({ chain }) =>
          chain()
            .focus()
            .insertContent({
              type: this.name,
              attrs: { sceneId: newSceneId(), title: title ?? null },
            })
            .run(),
    };
  },
});

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c] as string,
  );
}
