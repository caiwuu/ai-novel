import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const selectionHighlightKey = new PluginKey<boolean>("anBlurSelectionHighlight");

/**
 * 编辑器失焦时保留选区高亮（如点击 BubbleMenu「自由改写」输入框、或在底部 AI 助手输入要求时）。
 * 用 ProseMirror Decoration 绘制，不改文档内容、不触发保存、也不进撤销栈。
 */
export const BlurSelectionHighlight = Extension.create({
  name: "blurSelectionHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin<boolean>({
        key: selectionHighlightKey,
        state: {
          init: () => false,
          apply(tr, prev) {
            const meta = tr.getMeta(selectionHighlightKey);
            return typeof meta === "boolean" ? meta : prev;
          },
        },
        props: {
          handleDOMEvents: {
            blur(view) {
              view.dispatch(view.state.tr.setMeta(selectionHighlightKey, true));
              return false;
            },
            focus(view) {
              view.dispatch(view.state.tr.setMeta(selectionHighlightKey, false));
              return false;
            },
          },
          decorations(state) {
            const blurred = selectionHighlightKey.getState(state);
            if (!blurred) return null;
            const { from, to, empty } = state.selection;
            if (empty || from >= to) return null;
            return DecorationSet.create(state.doc, [
              Decoration.inline(from, to, { class: "an-blur-selection" }),
            ]);
          },
        },
      }),
    ];
  },
});
