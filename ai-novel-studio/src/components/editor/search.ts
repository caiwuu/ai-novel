/**
 * 查找 / 替换（⌘F / ⌘⌥F）。
 *
 * 之前按 ⌘F 走的是浏览器自带查找：只能找不能换，而且长章节里 ProseMirror 的
 * 文本被切成很多节点，浏览器高亮会跳来跳去。这里在文档模型上做：
 * - 按「段落」拼接文本再匹配，加粗 / 着色切开的文字也能搜到
 * - 用 Decoration 高亮全部命中，当前项单独着色
 * - 替换走事务，⌘Z 可撤销；「全部替换」是一次事务，一次撤销全部回来
 */
import { Extension, type CommandProps } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

export interface SearchMatch {
  from: number;
  to: number;
}

export interface SearchState {
  query: string;
  matches: SearchMatch[];
  /** 当前项下标；没有命中时为 -1 */
  index: number;
  decorations: DecorationSet;
}

export const searchKey = new PluginKey<SearchState>("an-search");

type Meta = { query?: string; index?: number };

/** 在文档里找出所有命中。按段落拼文本，记下每个字符对应的文档位置 */
export function findMatches(doc: PMNode, query: string): SearchMatch[] {
  if (!query) return [];
  const out: SearchMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = "";
    const map: number[] = [];
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i++) {
          map.push(pos + 1 + offset + i);
        }
        text += child.text;
      } else {
        // 行内非文本节点（换行等）：断开，别让匹配跨过去
        text += "\u0000";
        map.push(-1);
      }
    });
    let from = 0;
    while (from <= text.length - query.length) {
      const i = text.indexOf(query, from);
      if (i < 0) break;
      const start = map[i];
      const end = map[i + query.length - 1];
      if (start >= 0 && end >= 0) out.push({ from: start, to: end + 1 });
      from = i + Math.max(1, query.length);
    }
    return false;
  });
  return out;
}

function build(doc: PMNode, query: string, index: number): SearchState {
  const matches = findMatches(doc, query);
  const idx = matches.length === 0 ? -1 : Math.min(Math.max(index, 0), matches.length - 1);
  const decorations = DecorationSet.create(
    doc,
    matches.map((m, i) =>
      Decoration.inline(m.from, m.to, {
        class: i === idx ? "an-search-hit an-search-hit--current" : "an-search-hit",
      }),
    ),
  );
  return { query, matches, index: idx, decorations };
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    search: {
      setSearchQuery: (query: string) => ReturnType;
      searchNext: () => ReturnType;
      searchPrev: () => ReturnType;
      replaceCurrent: (replacement: string) => ReturnType;
      replaceAll: (replacement: string) => ReturnType;
    };
  }
}

export const Search = Extension.create({
  name: "search",

  addProseMirrorPlugins() {
    return [
      new Plugin<SearchState>({
        key: searchKey,
        state: {
          init: () => ({ query: "", matches: [], index: -1, decorations: DecorationSet.empty }),
          apply(tr, prev, _old, newState) {
            const meta = tr.getMeta(searchKey) as Meta | undefined;
            if (meta) {
              return build(newState.doc, meta.query ?? prev.query, meta.index ?? prev.index);
            }
            if (!prev.query) return prev;
            // 文档变了：重新匹配（当前项按「光标后第一个」保持在附近）
            if (tr.docChanged) {
              const next = build(newState.doc, prev.query, prev.index);
              return next;
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            return searchKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },

  addCommands() {
    const select = (index: number) =>
      ({ state, tr, dispatch }: CommandProps) => {
        const s = searchKey.getState(state);
        if (!s || s.matches.length === 0) return false;
        const i = (index + s.matches.length) % s.matches.length;
        const m = s.matches[i];
        if (dispatch) {
          tr.setMeta(searchKey, { index: i });
          tr.setSelection(TextSelection.create(tr.doc, m.from, m.to));
          tr.scrollIntoView();
          dispatch(tr);
        }
        return true;
      };

    return {
      setSearchQuery:
        (query: string) =>
        ({ state, tr, dispatch }) => {
          if (dispatch) {
            // 从光标位置往后找第一个命中，作为当前项
            const matches = findMatches(state.doc, query);
            const cur = state.selection.from;
            let index = matches.findIndex((m) => m.from >= cur);
            if (index < 0) index = 0;
            tr.setMeta(searchKey, { query, index });
            dispatch(tr);
          }
          return true;
        },
      searchNext:
        () =>
        (props) => {
          const s = searchKey.getState(props.state);
          if (!s) return false;
          return select(s.index + 1)(props);
        },
      searchPrev:
        () =>
        (props) => {
          const s = searchKey.getState(props.state);
          if (!s) return false;
          return select(s.index - 1)(props);
        },
      replaceCurrent:
        (replacement: string) =>
        ({ state, tr, dispatch }) => {
          const s = searchKey.getState(state);
          if (!s || s.index < 0) return false;
          const m = s.matches[s.index];
          if (dispatch) {
            if (replacement) {
              const marks = state.doc.resolve(m.from).marks();
              tr.replaceWith(m.from, m.to, state.schema.text(replacement, marks));
            } else {
              tr.delete(m.from, m.to);
            }
            // 替换后当前项停在原位（下一个命中自然顶上来）
            tr.setMeta(searchKey, { index: s.index });
            dispatch(tr);
          }
          return true;
        },
      replaceAll:
        (replacement: string) =>
        ({ state, tr, dispatch }) => {
          const s = searchKey.getState(state);
          if (!s || s.matches.length === 0) return false;
          if (dispatch) {
            // 从后往前换，前面的位置不受影响
            for (let i = s.matches.length - 1; i >= 0; i--) {
              const m = s.matches[i];
              if (replacement) {
                const marks = state.doc.resolve(m.from).marks();
                tr.replaceWith(m.from, m.to, state.schema.text(replacement, marks));
              } else {
                tr.delete(m.from, m.to);
              }
            }
            tr.setMeta(searchKey, { index: 0 });
            dispatch(tr);
          }
          return true;
        },
    };
  },
});
