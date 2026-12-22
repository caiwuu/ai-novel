"use client";

import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor as TiptapEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import { TextStyle } from "@tiptap/extension-text-style";
import { Color } from "@tiptap/extension-color";
import TextAlign from "@tiptap/extension-text-align";
import Highlight from "@tiptap/extension-highlight";
import Underline from "@tiptap/extension-underline";
import {
  IconBold,
  IconItalic,
  IconUnderline,
  IconStrike,
  IconColor,
  IconPalette,
  IconList,
  IconListOl,
  IconChevronDown,
  IconLightning,
  IconExpand,
} from "../icons";
import { ScrollArea } from "../ui/scroll-area";
import { Checkbox } from "../ui/checkbox";
import type { ProseMirrorDoc } from "@/lib/api";
import { countWordsLive } from "@/lib/pm-plaintext";
import { FontSize } from "./font-size";
import { SceneBreak } from "./scene-break";
import { BlurSelectionHighlight } from "./selection-highlight";
import { Search, searchKey } from "./search";
import { handleCleanPaste, typesetDocument } from "./typeset";
import {
  FONT_STACKS,
  WIDTHS,
  editorPrefsStyle,
  setEditorPrefs,
  useEditorPrefs,
  type EditorPrefs,
} from "@/lib/editor-prefs";
import { isComposingEnter } from "@/lib/ime";

/** 各章滚动位置（模块级：切章时组件不卸载，跨章节保留） */
const scrollMemory = new Map<string, number>();

/** 与后端 enqueue-editor-task.ts 的 SELECTION_MAX_CHARS 对齐 */
const SELECTION_MAX_CHARS = 5000;

const EMPTY_DOC: ProseMirrorDoc = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const toolbarBtn =
  "w-7 h-7 grid place-items-center rounded text-text-soft hover:bg-bg hover:text-text transition-colors";
const toolbarBtnActive =
  "w-7 h-7 grid place-items-center rounded bg-brand-soft text-brand transition-colors";

interface DropdownOption {
  value: string;
  label: string;
  hint?: string;
}

const blockStyleOptions: DropdownOption[] = [
  { value: "paragraph", label: "正文", hint: "14px / 1.8" },
  { value: "h1", label: "标题 1", hint: "22px bold" },
  { value: "h2", label: "标题 2", hint: "18px bold" },
  { value: "h3", label: "标题 3", hint: "15px bold" },
  { value: "quote", label: "引用", hint: "左侧紫色竖条" },
  { value: "code", label: "代码块", hint: "等宽字体" },
];

const fontSizeOptions: DropdownOption[] = [
  { value: "12px", label: "12" },
  { value: "13px", label: "13" },
  { value: "14px", label: "14" },
  { value: "16px", label: "16" },
  { value: "18px", label: "18" },
  { value: "20px", label: "20" },
  { value: "24px", label: "24" },
];

const colorPalette = [
  { name: "默认", value: null },
  { name: "紫", value: "#6c5ce7" },
  { name: "粉", value: "#ec4899" },
  { name: "红", value: "#ef4444" },
  { name: "橙", value: "#f59e0b" },
  { name: "绿", value: "#22c55e" },
  { name: "蓝", value: "#3b82f6" },
  { name: "灰", value: "#6b7280" },
];

const highlightPalette = [
  { name: "无", value: null },
  { name: "黄", value: "#fef3c7" },
  { name: "粉", value: "#fce7f3" },
  { name: "蓝", value: "#dbeafe" },
  { name: "绿", value: "#d1fae5" },
  { name: "紫", value: "#ede9fe" },
];

const alignOptions = [
  { value: "left", label: "左对齐" },
  { value: "center", label: "居中" },
  { value: "right", label: "右对齐" },
  { value: "justify", label: "两端对齐" },
];

/** §19.5 BubbleMenu 上的快捷 AI 动作 */
export type BubbleAIAction =
  | "enhance_conflict"
  | "add_excitement"
  | "tune_pacing"
  | "polish_compress"
  | "bubble_rewrite";

/** M7.4b：选区收藏目标（灵感库 or 素材库三分类） */
export type CollectTarget = "inspiration" | "scene" | "prop" | "dialog";

interface Props {
  /** 章节 id，切换时会重置编辑器内容 */
  chapterId?: string;
  /** 服务端的 ProseMirror JSON；null/undefined 视为空白章节 */
  initialDoc?: ProseMirrorDoc | null;
  /** 字数变化（本地实时） */
  onWordCountChange?: (count: number) => void;
  /**
   * 内容变化：父组件会节流后保存。
   * 第二个参数是这份正文当前的归属章节——切章后详情还没到的窗口里，
   * 编辑器显示的仍是上一章，父级不能按"当前章"去写。
   */
  onDocChange?: (doc: ProseMirrorDoc, chapterId?: string) => void;
  /** false 时编辑器只读（切章、详情加载期间用，避免改动落到上一章的文档树上） */
  editable?: boolean;
  /** M3.4：编辑器实例就绪 / 切章重新创建时回调，给父级用于流式插入 */
  onEditorReady?: (editor: TiptapEditor | null) => void;
  /** 光标移动到另一场时回调（右栏场景列表据此高亮"当前场"） */
  onCurrentSceneChange?: (sceneId: string) => void;
  /** §19.5：BubbleMenu 上点了 AI 快捷键，让父级跑 task。selection 由父级从 editor 取。 */
  onBubbleAI?: (action: BubbleAIAction, hint?: string) => void;
  /** M7.4b：把当前选区收藏为灵感 / 素材。resolve 表示保存成功。 */
  onCollectSelection?: (target: CollectTarget) => Promise<void>;
  /** 选区字数变化（状态栏「选中 N 字」） */
  onSelectionChars?: (n: number) => void;
  /** 专注模式状态（仅用于工具栏按钮高亮） */
  /** 第 1 场标题（多场或已命名时在正文顶部展示同款分隔标头） */
  firstSceneTitle?: string | null;
  onDeleteFirstScene?: () => void;
  focusMode?: boolean;
  /** 切换专注模式（点工具栏右侧的 ⤢ 按钮触发） */
  onToggleFocusMode?: () => void;
  /**
   * 强制以 initialDoc 重置编辑器的信号（冲突解决「放弃本地」时 +1）。
   * 自动保存回写 contentJson 新引用不再触发重置——否则每次保存都会
   * setContent，打字中的用户会光标失焦 / 丢选区。
   */
  docEpoch?: number;
}

export default function ChapterEditor({
  chapterId,
  initialDoc,
  onWordCountChange,
  onDocChange,
  onEditorReady,
  onCurrentSceneChange,
  onBubbleAI,
  onCollectSelection,
  onSelectionChars,
  firstSceneTitle,
  onDeleteFirstScene,
  focusMode,
  onToggleFocusMode,
  docEpoch,
  editable,
}: Props) {
  const [, force] = useState(0);
  const refresh = () => force((n) => n + 1);
  const prefs = useEditorPrefs();
  const typewriterRef = useRef(prefs.typewriter);
  useEffect(() => {
    typewriterRef.current = prefs.typewriter;
  }, [prefs.typewriter]);

  /**
   * 打字机模式：光标所在行停在可视区 40% 高度处，一直往下写视线不用往下追。
   * 只在编辑器有焦点、没有选区时跟随，免得拖选文字时画面乱跳。
   */
  // 打字机模式底部留白：按滚动区实际高度的 65% 算（窄屏整页有 zoom，vh 不准）
  const [typewriterPad, setTypewriterPad] = useState(400);

  const followCaret = (ed: TiptapEditor) => {
    if (!typewriterRef.current || !ed.isFocused || !ed.state.selection.empty) return;
    const viewport = ed.view.dom.closest("[data-radix-scroll-area-viewport]") as HTMLElement | null;
    if (!viewport) return;
    try {
      const caret = ed.view.coordsAtPos(ed.state.selection.head);
      const vr = viewport.getBoundingClientRect();
      const target = vr.top + vr.height * 0.4;
      // 窄屏整页有 CSS zoom：屏幕坐标是缩放后的像素，scrollTop 是缩放前的，要换算
      const scale = vr.height / (viewport.clientHeight || vr.height || 1);
      const delta = (caret.top - target) / (scale || 1);
      if (Math.abs(delta) > 4) viewport.scrollTop += delta;
    } catch {
      /* 光标位置算不出（文档正在重建）：这一下不跟 */
    }
  };

  // 是否正处于"以服务端内容回填"过程，期间不要触发 onDocChange
  const hydratingRef = useRef(false);
  // 编辑器里这份内容属于哪一章。只在回填内容时更新，与文档树严格同步；
  // onUpdate 的闭包不随 props 刷新，也必须靠它取值。
  const loadedChapterIdRef = useRef(chapterId);

  /**
   * 光标落在第几场 —— 在前端按文档算，不走服务端。
   *
   * 之前是让右栏读 `GET /chapters/:id/context` 里的 currentScene，但那个请求不带光标位置，
   * 服务端只能默认按章末算，于是高亮永远钉在最后一场，第一场怎么点都亮不起来。
   *
   * 规则：光标前最近的那个 sceneBreak 就是当前场；一个都没有 = 前导场。
   * 前导场的 id 与后端 `leadSceneId()` 约定一致。
   */
  const lastSceneIdRef = useRef<string | null>(null);
  const reportCurrentScene = (ed: TiptapEditor) => {
    const cid = loadedChapterIdRef.current;
    if (!cid) return;
    const pos = ed.state.selection.from;
    let sceneId = `${cid}__lead`;
    ed.state.doc.descendants((node, p) => {
      if (p > pos) return false; // 严格越过光标后再停；点在 sceneBreak 节点本身上（p === pos）应算入该场
      if (node.type.name === "sceneBreak" && node.attrs?.sceneId) {
        sceneId = node.attrs.sceneId as string;
      }
      return true;
    });
    if (sceneId !== lastSceneIdRef.current) {
      lastSceneIdRef.current = sceneId;
      onCurrentSceneChange?.(sceneId);
    }
  };

  const wcTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleWordCount = (ed: TiptapEditor) => {
    if (wcTimerRef.current) return;
    wcTimerRef.current = setTimeout(() => {
      wcTimerRef.current = null;
      onWordCountChange?.(countWords(ed));
    }, 150);
  };
  useEffect(
    () => () => {
      if (wcTimerRef.current) clearTimeout(wcTimerRef.current);
    },
    [],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      TextStyle,
      Color,
      FontSize,
      // 工具栏一直有下划线按钮并调用 toggleUnderline()，但扩展从未注册 → 点击无效
      Underline,
      SceneBreak,
      BlurSelectionHighlight,
      Search,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Highlight.configure({ multicolor: true }),
    ],
    content: initialDoc ?? EMPTY_DOC,
    immediatelyRender: false,
    editorProps: {
      // 外部粘贴按纯文本、一行一段，丢掉 Word / 网页带来的样式、空行与全角缩进
      handlePaste: (view, event) => handleCleanPaste(view, event),
      // 中文稿不需要浏览器英文拼写检查的红波浪线
      attributes: { spellcheck: "false" },
    },
    // 查找的命中数 / 当前项只改插件状态、不改文档，也要让面板跟着刷新
    onTransaction: ({ transaction }) => {
      if (transaction.getMeta(searchKey)) refresh();
    },
    onSelectionUpdate: ({ editor }) => {
      refresh();
      reportCurrentScene(editor);
      followCaret(editor);
      const sel = editor.state.selection;
      onSelectionChars?.(
        sel.empty ? 0 : countWordsLive(editor.state.doc.textBetween(sel.from, sel.to, "\n", "")),
      );
    },
    onUpdate: ({ editor }) => {
      refresh();
      // 插入 / 删除分隔符也会改变"光标在第几场"
      reportCurrentScene(editor);
      // 字数节流到 ~150ms 一次：上层 Editor 很大，每个键都让它重渲染，长章节打字会卡
      scheduleWordCount(editor);
      if (!hydratingRef.current) {
        onDocChange?.(
          editor.getJSON() as ProseMirrorDoc,
          loadedChapterIdRef.current,
        );
      }
    },
  });

  // 最新 initialDoc 引用（供重置时取值，但引用变化本身不触发重置）
  const initialDocRef = useRef(initialDoc);
  initialDocRef.current = initialDoc;

  // 章节切换 / 冲突「放弃本地」(docEpoch+1)：用 setContent(emitUpdate=false) 静默刷新。
  // 注意依赖里没有 initialDoc——自动保存成功回写的新 contentJson 引用不应重置编辑器,
  // 否则正在输入的用户会失焦、光标跳动（曾是真实 bug）。
  useEffect(() => {
    if (!editor) return;
    const viewport = editor.view.dom.closest("[data-radix-scroll-area-viewport]") as HTMLElement | null;
    hydratingRef.current = true;
    loadedChapterIdRef.current = chapterId;
    editor.commands.setContent(initialDocRef.current ?? EMPTY_DOC, {
      emitUpdate: false,
    });
    // 切回来时接着上次看到的位置（会话内有效）
    if (viewport) {
      const top = (chapterId && scrollMemory.get(chapterId)) || 0;
      requestAnimationFrame(() => {
        viewport.scrollTop = top;
      });
    }
    onWordCountChange?.(countWords(editor));
    hydratingRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, chapterId, docEpoch]);

  // 详情加载期间编辑器里还是上一章的内容：锁住输入，否则这些字会被算进新章
  useEffect(() => {
    // 第二个参数 false：Tiptap 的 setEditable 默认会派发一次 update 事件，
    // 被当成「正文改了」——每打开一章都白存一次、version +1，
    // 另一个标签页开着同一章时就会凭空弹出版本冲突
    editor?.setEditable(editable !== false, false);
  }, [editor, editable]);

  useEffect(() => {
    if (editor) onWordCountChange?.(countWords(editor));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  useEffect(() => {
    if (!prefs.typewriter || !editor) return;
    const viewport = editor.view.dom.closest("[data-radix-scroll-area-viewport]") as HTMLElement | null;
    if (!viewport) return;
    const measure = () => setTypewriterPad(Math.round(viewport.clientHeight * 0.65));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(viewport);
    return () => ro.disconnect();
  }, [prefs.typewriter, editor]);

  // 记住每章滚到哪：切章时编辑器会整个卸载重建，只能边滚边记
  useEffect(() => {
    if (!editor) return;
    const viewport = editor.view.dom.closest("[data-radix-scroll-area-viewport]") as HTMLElement | null;
    if (!viewport) return;
    const onScroll = () => {
      const id = loadedChapterIdRef.current;
      if (id && !hydratingRef.current) scrollMemory.set(id, viewport.scrollTop);
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => viewport.removeEventListener("scroll", onScroll);
  }, [editor]);

  // ---- 一键排版 ----
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);
  const runTypeset = () => {
    if (!editor) return;
    const n = typesetDocument(editor);
    setNotice(n === 0 ? "已经很整齐，没有需要整理的地方" : `已整理 ${n} 处（删空行、去首尾空白、标点与引号统一），⌘Z 可撤销`);
  };

  // ---- 查找 / 替换 ----
  const [findOpen, setFindOpen] = useState(false);
  const [findReplace, setFindReplace] = useState(false);
  const findInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editor) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      // ⌘F 查找；⌘⌥F / Ctrl+H 查找替换（⌘H 在 macOS 是隐藏窗口，不能占）
      const wantFind = k === "f" && !e.altKey && !e.shiftKey;
      const wantReplace = (k === "f" && e.altKey) || (e.ctrlKey && !e.metaKey && k === "h");
      if (!wantFind && !wantReplace) return;
      e.preventDefault();
      setFindOpen(true);
      if (wantReplace) setFindReplace(true);
      // 选中的文字直接作为查找词
      const sel = editor.state.selection;
      if (!sel.empty) {
        const text = editor.state.doc.textBetween(sel.from, sel.to, " ", " ");
        if (text && text.length <= 100 && !text.includes("\n")) {
          editor.commands.setSearchQuery(text);
        }
      }
      requestAnimationFrame(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editor]);

  const closeFind = () => {
    setFindOpen(false);
    editor?.commands.setSearchQuery("");
    editor?.commands.focus();
  };

  // M3.4：把 editor 实例上抛
  useEffect(() => {
    onEditorReady?.(editor);
    return () => onEditorReady?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  if (!editor) {
    return (
      <ScrollArea className="flex-1 min-h-0">
        <div className="px-8 py-5 max-w-[760px]" />
      </ScrollArea>
    );
  }

  // 选区字数（不是 PM 位置差——跨段落时位置差每跨一个块会多算 2）
  const sel = editor.state.selection;
  const selectionLength = sel.empty
    ? 0
    : editor.state.doc.textBetween(sel.from, sel.to, "\n", "").length;
  // 后端 enqueueEditorTask 会直接拒掉超长选区，按钮先灰掉省一次往返
  const selectionTooLong = selectionLength > SELECTION_MAX_CHARS;

  return (
    <>
      {/* 富文本工具栏 */}
      <div className="px-6 py-1.5 border-y border-border-soft flex items-center flex-wrap gap-x-0.5 gap-y-1 text-[12px]">
        <BlockStyleDropdown editor={editor} />
        <span className="w-px h-4 bg-border mx-1 shrink-0" />
        <FontSizeDropdown editor={editor} />
        <span className="w-px h-4 bg-border mx-1 shrink-0" />
        <ToolbarToggle
          active={editor.isActive("bold")}
          onClick={() => editor.chain().focus().toggleBold().run()}
          icon={<IconBold width={14} height={14} />}
          title="加粗 ⌘B"
        />
        <ToolbarToggle
          active={editor.isActive("italic")}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          icon={<IconItalic width={14} height={14} />}
          title="斜体 ⌘I"
        />
        <ToolbarToggle
          active={editor.isActive("underline")}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          icon={<IconUnderline width={14} height={14} />}
          title="下划线 ⌘U"
        />
        <ToolbarToggle
          active={editor.isActive("strike")}
          onClick={() => editor.chain().focus().toggleStrike().run()}
          icon={<IconStrike width={14} height={14} />}
          title="删除线"
        />
        <span className="w-px h-4 bg-border mx-1 shrink-0" />
        <ColorPicker editor={editor} />
        <HighlightPicker editor={editor} />
        <span className="w-px h-4 bg-border mx-1 shrink-0" />
        <AlignPicker editor={editor} />
        <ToolbarToggle
          active={editor.isActive("bulletList")}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          icon={<IconList width={14} height={14} />}
          title="无序列表"
        />
        <ToolbarToggle
          active={editor.isActive("orderedList")}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          icon={<IconListOl width={14} height={14} />}
          title="有序列表"
        />
        <span className="w-px h-4 bg-border mx-1 shrink-0" aria-hidden />
        <TypographyMenu prefs={prefs} />
        <button
          onClick={runTypeset}
          title="一键排版：删除空行、去掉段首段尾空格（含全角缩进）、中文旁的半角标点改全角、... 改 ……、引号统一成本章多数的样式。⌘Z 可撤销"
          className="h-7 px-2 inline-flex items-center justify-center whitespace-nowrap shrink-0 rounded text-[12px] text-text-soft hover:bg-bg hover:text-text transition-colors"
        >
          排版
        </button>
        <button
          onClick={() => {
            setFindOpen(true);
            requestAnimationFrame(() => findInputRef.current?.focus());
          }}
          title="查找 ⌘F · 替换 ⌘⌥F"
          className="h-7 px-2 inline-flex items-center justify-center whitespace-nowrap shrink-0 rounded text-[12px] text-text-soft hover:bg-bg hover:text-text transition-colors"
        >
          查找
        </button>
        <button
          onClick={() => editor.chain().focus().insertSceneBreak().run()}
          title="插入场景分隔（换地点 / 换时间 / 换视角时用）"
          aria-label="插入场景分隔"
          className="h-7 px-2 inline-flex items-center justify-center whitespace-nowrap shrink-0 rounded text-[12px] text-text-soft hover:bg-bg hover:text-text transition-colors"
        >
          ◇ 分场
        </button>
        {onToggleFocusMode && (
          <button
            onClick={onToggleFocusMode}
            title={focusMode ? "退出专注模式 (⌘.)" : "进入专注模式 (⌘.)"}
            aria-label={focusMode ? "退出专注模式" : "进入专注模式"}
            aria-pressed={!!focusMode}
            className={`ml-auto w-7 h-7 grid place-items-center shrink-0 rounded transition-colors ${
              focusMode
                ? "bg-brand-soft text-brand"
                : "text-text-soft hover:bg-bg hover:text-text"
            }`}
          >
            <IconExpand width={14} height={14} />
          </button>
        )}
      </div>

      {notice && (
        <div className="relative z-20">
          <div className="absolute left-1/2 -translate-x-1/2 top-2 px-3 py-1.5 rounded-md bg-[#1f1f2c] text-white text-[12px] shadow-lg">
            {notice}
          </div>
        </div>
      )}
      {findOpen && (
        <FindPanel
          editor={editor}
          inputRef={findInputRef}
          showReplace={findReplace}
          onToggleReplace={() => setFindReplace((v) => !v)}
          onClose={closeFind}
        />
      )}

      {/* 编辑区 */}
      <ScrollArea className="flex-1 min-h-0">
        <div
          className={`px-8 py-5 relative ${focusMode ? "mx-auto" : ""}`}
          style={{
            ...editorPrefsStyle(prefs),
            maxWidth: WIDTHS[prefs.width].px,
            // 打字机模式要让最后一行也能停到屏幕中上部，底部留出半屏空白
            paddingBottom: prefs.typewriter ? typewriterPad : undefined,
          }}
        >
          {firstSceneTitle && (
            <div
              className="an-scene-break !mt-0 !mb-4 select-none"
              aria-label={`第 1 场：${firstSceneTitle}`}
            >
              <span className="an-scene-break__line" />
              <span className="an-scene-break__label">{firstSceneTitle}</span>
              {onDeleteFirstScene && (
                <button
                  type="button"
                  onClick={onDeleteFirstScene}
                  title="删除这一场的信息（正文不受影响）"
                  aria-label="删除第 1 场"
                  className="-ml-1 w-4 h-4 grid place-items-center rounded text-[12px] leading-none text-text-mute hover:text-danger hover:bg-bg"
                >
                  ×
                </button>
              )}
              <span className="an-scene-break__line" />
            </div>
          )}
          <EditorContent
            editor={editor}
            className={`editor-content tiptap-content outline-none transition-opacity ${
              editable === false ? "opacity-50" : ""
            }`}
          />
        </div>
      </ScrollArea>

      {/* §19.5 选区 AI 浮动菜单 — 长度 ≥ 5 才显示 */}
      <BubbleMenu
        editor={editor}
        options={{ placement: "top" }}
        shouldShow={({ editor }) => {
          const s = editor.state.selection;
          if (s.empty) return false;
          // 按真实字符数判定：PM 位置差跨一个块就多算 2，3 个字也会弹出来
          return editor.state.doc.textBetween(s.from, s.to, "\n", "").length >= 5;
        }}
        className="flex items-center bg-[#1f1f2c] text-white rounded-lg shadow-lg px-1 py-0.5 text-[12px] whitespace-nowrap"
      >
        <span className="flex items-center gap-1 px-2 py-1 text-white/80">
          <IconLightning width={12} height={12} />
          AI
        </span>
        <span className="w-px h-3 bg-white/20" />
        {selectionTooLong ? (
          <span className="px-2 py-1 text-white/60">
            选区 {selectionLength} 字，超过 {SELECTION_MAX_CHARS} 字上限
          </span>
        ) : (
          <>
            <BubbleAIBtn label="增强冲突" onClick={() => onBubbleAI?.("enhance_conflict")} />
            <span className="w-px h-3 bg-white/20" />
            <BubbleAIBtn label="加爽点" onClick={() => onBubbleAI?.("add_excitement")} />
            <span className="w-px h-3 bg-white/20" />
            <BubbleAIBtn label="调节奏" onClick={() => onBubbleAI?.("tune_pacing")} />
            <span className="w-px h-3 bg-white/20" />
            <BubbleAIBtn label="去水" onClick={() => onBubbleAI?.("polish_compress")} />
            <span className="w-px h-3 bg-white/20" />
            <BubbleFreeRewrite onSubmit={(hint) => onBubbleAI?.("bubble_rewrite", hint)} />
          </>
        )}
        {onCollectSelection && (
          <>
            <span className="w-px h-3 bg-white/20" />
            <BubbleCollect onCollect={onCollectSelection} />
          </>
        )}
      </BubbleMenu>
    </>
  );
}

function BubbleAIBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="px-2 py-1 hover:bg-white/10 rounded transition-colors"
    >
      {label}
    </button>
  );
}

function BubbleFreeRewrite({ onSubmit }: { onSubmit: (hint: string) => void }) {
  const [open, setOpen] = useState(false);
  const [hint, setHint] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="px-2 py-1 hover:bg-white/10 rounded text-white/85 flex items-center gap-1"
      >
        自由改写
        <IconChevronDown width={10} height={10} />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1 bg-[#1f1f2c] border border-white/10 rounded-lg shadow-xl p-2 w-[260px] z-50">
          <input
            autoFocus
            value={hint}
            onChange={(e) => setHint(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
                return;
              }
              if (e.key !== "Enter") return;
              // 中文输入法回车是在上屏候选词，不是提交
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                return;
              }
              e.preventDefault();
              if (!hint.trim()) {
                setError("请先描述你想要的改动");
                return;
              }
              onSubmit(hint.trim());
              setHint("");
              setError(null);
              setOpen(false);
            }}
            placeholder="例：改成第一人称、更口语化…"
            className="w-full bg-black/40 text-white placeholder:text-white/40 text-[12px] rounded px-2 py-1.5 outline-none"
          />
          <div
            className={`text-[10.5px] mt-1 ${error ? "text-red-300" : "text-white/50"}`}
          >
            {error ?? "回车提交"}
          </div>
        </div>
      )}
    </div>
  );
}

/** M7.4b：选区收藏下拉 — 灵感库（custom）或素材库（scene/prop/dialog） */
function BubbleCollect({
  onCollect,
}: {
  onCollect: (target: CollectTarget) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<
    { target: CollectTarget; phase: "saving" | "done" | "error" } | null
  >(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const options: Array<{ target: CollectTarget; label: string; hint: string }> = [
    { target: "inspiration", label: "存为灵感", hint: "灵感库 · 自定义" },
    { target: "scene", label: "素材 · 场景", hint: "环境 / 氛围描写" },
    { target: "prop", label: "素材 · 道具", hint: "物品 / 法宝设定" },
    { target: "dialog", label: "素材 · 台词", hint: "对白 / 金句模板" },
  ];

  const run = async (target: CollectTarget) => {
    if (state?.phase === "saving") return;
    setState({ target, phase: "saving" });
    try {
      await onCollect(target);
      setState({ target, phase: "done" });
      setTimeout(() => {
        setOpen(false);
        setState(null);
      }, 900);
    } catch {
      setState({ target, phase: "error" });
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="px-2 py-1 hover:bg-white/10 rounded text-white/85 flex items-center gap-1"
      >
        收藏
        <IconChevronDown width={10} height={10} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 bg-[#1f1f2c] border border-white/10 rounded-lg shadow-xl py-1 w-[190px] z-50">
          {options.map((o) => {
            const cur = state?.target === o.target ? state : null;
            return (
              <button
                key={o.target}
                onClick={() => void run(o.target)}
                disabled={state?.phase === "saving"}
                className="w-full px-3 py-1.5 text-left hover:bg-white/10 disabled:opacity-50 flex items-center gap-2"
              >
                <span className="flex-1 text-[12px] text-white/90">
                  {cur?.phase === "done"
                    ? "✓ 已收藏"
                    : cur?.phase === "saving"
                      ? "保存中…"
                      : cur?.phase === "error"
                        ? "失败，点击重试"
                        : o.label}
                </span>
                <span className="text-[10.5px] text-white/40">{o.hint}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ToolbarToggle({
  active,
  onClick,
  icon,
  title,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title?: string;
}) {
  return (
    <button
      onClick={onClick}
      className={active ? toolbarBtnActive : toolbarBtn}
      title={title}
      aria-label={title}
      aria-pressed={active}
    >
      {icon}
    </button>
  );
}

function BlockStyleDropdown({ editor }: { editor: TiptapEditor }) {
  const value = currentBlockStyle(editor);
  const current = blockStyleOptions.find((o) => o.value === value) ?? blockStyleOptions[0];

  return (
    <ToolbarDropdown
      label={current.label}
      width={150}
      options={blockStyleOptions}
      value={value}
      onChange={(v) => applyBlockStyle(editor, v)}
    />
  );
}

function applyBlockStyle(editor: TiptapEditor, v: string) {
  const c = editor.chain().focus();
  if (v === "paragraph") c.setParagraph().run();
  else if (v === "h1") c.setHeading({ level: 1 }).run();
  else if (v === "h2") c.setHeading({ level: 2 }).run();
  else if (v === "h3") c.setHeading({ level: 3 }).run();
  else if (v === "quote") c.setBlockquote().run();
  else if (v === "code") c.setCodeBlock().run();
}

function currentBlockStyle(editor: TiptapEditor): string {
  if (editor.isActive("heading", { level: 1 })) return "h1";
  if (editor.isActive("heading", { level: 2 })) return "h2";
  if (editor.isActive("heading", { level: 3 })) return "h3";
  if (editor.isActive("blockquote")) return "quote";
  if (editor.isActive("codeBlock")) return "code";
  return "paragraph";
}

function FontSizeDropdown({ editor }: { editor: TiptapEditor }) {
  const raw = editor.getAttributes("textStyle").fontSize as string | undefined;
  const known = fontSizeOptions.find((o) => o.value === raw);
  // 粘贴进来的内容可能带 15px 这种非预设值：如实显示，
  // 而不是静默回落成"14"让工具栏和渲染结果对不上
  const options: DropdownOption[] =
    raw && !known
      ? [...fontSizeOptions, { value: raw, label: raw.replace(/px$/, "") }]
      : fontSizeOptions;
  const value = raw ?? "";
  const label = raw ? raw.replace(/px$/, "") : "默认";

  return (
    <ToolbarDropdown
      label={label}
      width={90}
      // "默认" = 清掉行内 font-size，跟随主题；选 14 是打上一个显式的 14px
      options={[{ value: "", label: "默认", hint: "跟随主题" }, ...options]}
      value={value}
      onChange={(v) =>
        v
          ? editor.chain().focus().setFontSize(v).run()
          : editor.chain().focus().unsetFontSize().run()
      }
    />
  );
}

function ToolbarDropdown({
  label,
  width,
  options,
  value,
  onChange,
}: {
  label: string;
  width: number;
  options: DropdownOption[];
  value: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1 px-1.5 h-7 rounded whitespace-nowrap shrink-0 transition-colors ${
          open ? "bg-bg text-text" : "text-text-soft hover:bg-bg"
        }`}
      >
        {label}
        <IconChevronDown width={12} height={12} />
      </button>
      {open && (
        <div
          className="absolute left-0 top-full mt-1 bg-panel border border-border rounded-lg shadow-lg z-30 py-1"
          style={{ minWidth: width }}
        >
          {options.map((o) => {
            const active = o.value === value;
            return (
              <button
                key={o.value}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-bg flex items-center gap-2 text-[12.5px]"
              >
                <span className="flex-1 text-text">{o.label}</span>
                {o.hint && (
                  <span className="text-[11px] text-text-mute">{o.hint}</span>
                )}
                {active && (
                  <span className="text-brand text-[12px] shrink-0">✓</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ColorPicker({ editor }: { editor: TiptapEditor }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = editor.getAttributes("textStyle").color as string | undefined;

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={open ? toolbarBtnActive : toolbarBtn}
        title="字色"
        aria-label="字色"
      >
        <IconColor width={14} height={14} />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1 bg-panel border border-border rounded-lg shadow-lg z-30 p-2 grid grid-cols-4 gap-1.5 w-[160px]">
          {colorPalette.map((c) => {
            const active = c.value === current || (!c.value && !current);
            return (
              <button
                key={c.name}
                onClick={() => {
                  if (c.value) editor.chain().focus().setColor(c.value).run();
                  else editor.chain().focus().unsetColor().run();
                  setOpen(false);
                }}
                title={c.name}
                className={`w-7 h-7 rounded grid place-items-center transition ${
                  active ? "ring-2 ring-brand" : "ring-1 ring-border hover:ring-brand"
                }`}
                style={c.value ? { background: c.value } : undefined}
              >
                {!c.value && <span className="text-[10px] text-text-mute">A</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function HighlightPicker({ editor }: { editor: TiptapEditor }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = editor.getAttributes("highlight").color as string | undefined;

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={open || editor.isActive("highlight") ? toolbarBtnActive : toolbarBtn}
        title="高亮"
        aria-label="高亮"
      >
        <IconPalette width={14} height={14} />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1 bg-panel border border-border rounded-lg shadow-lg z-30 p-2 grid grid-cols-3 gap-1.5 w-[140px]">
          {highlightPalette.map((c) => {
            const active = c.value === current || (!c.value && !current);
            return (
              <button
                key={c.name}
                onClick={() => {
                  if (c.value) editor.chain().focus().toggleHighlight({ color: c.value }).run();
                  else editor.chain().focus().unsetHighlight().run();
                  setOpen(false);
                }}
                title={c.name}
                className={`h-7 rounded transition ${
                  active ? "ring-2 ring-brand" : "ring-1 ring-border hover:ring-brand"
                }`}
                style={c.value ? { background: c.value } : undefined}
              >
                {!c.value && <span className="text-[10px] text-text-mute">无</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AlignIcon({ align }: { align: string }) {
  const d: Record<string, string> = {
    left: "M3 6h18M3 12h12M3 18h15",
    center: "M3 6h18M6 12h12M4 18h16",
    right: "M3 6h18M9 12h12M6 18h15",
    justify: "M3 6h18M3 12h18M3 18h18",
  };
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
    >
      <path d={d[align] ?? d.left} />
    </svg>
  );
}

function AlignPicker({ editor }: { editor: TiptapEditor }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const currentAlign =
    alignOptions.find((o) => editor.isActive({ textAlign: o.value }))?.value ??
    "left";

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const currentLabel =
    alignOptions.find((o) => o.value === currentAlign)?.label ?? "左对齐";

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        // 图标跟随当前段落的对齐方式：之前永远画左对齐，
        // 用户从工具栏看不出这一段到底是居中还是两端对齐
        className={open || currentAlign !== "left" ? toolbarBtnActive : toolbarBtn}
        title={`对齐：${currentLabel}`}
        aria-label={`对齐：${currentLabel}`}
      >
        <AlignIcon align={currentAlign} />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1 bg-panel border border-border rounded-lg shadow-lg z-30 py-1 min-w-[120px]">
          {alignOptions.map((o) => (
            <button
              key={o.value}
              onClick={() => {
                editor.chain().focus().setTextAlign(o.value).run();
                setOpen(false);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-bg flex items-center gap-2 text-[12.5px]"
            >
              <span className="flex-1 text-text">{o.label}</span>
              {currentAlign === o.value && (
                <span className="text-brand text-[12px] shrink-0">✓</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// 与后端 countWords(plainText, "cjk_strict") 同口径。
// 曾经用"去空白字符数"，比服务端多算全部中文标点（约 10-15%），
// 每次自动保存回写服务端字数，底部数字就会当场往下跳一截。
function countWords(editor: TiptapEditor): number {
  return countWordsLive(editor.getText());
}

/** 查找 / 替换面板：贴在工具栏下方右侧，不挡正文开头 */
function FindPanel({
  editor,
  inputRef,
  showReplace,
  onToggleReplace,
  onClose,
}: {
  editor: TiptapEditor;
  inputRef: React.RefObject<HTMLInputElement | null>;
  showReplace: boolean;
  onToggleReplace: () => void;
  onClose: () => void;
}) {
  // 查找词以插件状态为准（⌘F 带入选中文字时也走插件），输入框直接受控于它
  const state = searchKey.getState(editor.state);
  const query = state?.query ?? "";
  const [replacement, setReplacement] = useState("");
  const total = state?.matches.length ?? 0;
  const index = state?.index ?? -1;

  const onQuery = (v: string) => {
    editor.commands.setSearchQuery(v);
  };

  const keyNav = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (isComposingEnter(e)) return;
      if (e.shiftKey) editor.commands.searchPrev();
      else editor.commands.searchNext();
    }
  };

  const btn =
    "h-6 min-w-6 px-1.5 grid place-items-center rounded text-[11.5px] text-text-soft hover:bg-bg hover:text-text disabled:opacity-40 disabled:hover:bg-transparent";

  return (
    <div className="relative z-20">
      <div className="absolute right-6 top-2 w-[360px] bg-panel border border-border rounded-lg shadow-lg p-2 space-y-1.5">
        <div className="flex items-center gap-1">
          <button
            onClick={onToggleReplace}
            className={btn}
            title={showReplace ? "收起替换" : "展开替换（⌘⌥F）"}
            aria-label="切换替换"
          >
            {showReplace ? "▾" : "▸"}
          </button>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={keyNav}
            placeholder="查找"
            className="flex-1 min-w-0 h-7 px-2 rounded border border-border bg-bg text-[12.5px] outline-none focus:border-brand"
          />
          <span className="w-14 text-center text-[11px] text-text-mute tabular-nums">
            {query ? (total ? `${index + 1}/${total}` : "无结果") : ""}
          </span>
          <button
            className={btn}
            disabled={!total}
            onClick={() => editor.commands.searchPrev()}
            title="上一个（⇧回车）"
            aria-label="上一个"
          >
            ↑
          </button>
          <button
            className={btn}
            disabled={!total}
            onClick={() => editor.commands.searchNext()}
            title="下一个（回车）"
            aria-label="下一个"
          >
            ↓
          </button>
          <button className={btn} onClick={onClose} title="关闭（Esc）" aria-label="关闭查找">
            ✕
          </button>
        </div>
        {showReplace && (
          <div className="flex items-center gap-1 pl-7">
            <input
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  onClose();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (isComposingEnter(e)) return;
                  editor.commands.replaceCurrent(replacement);
                }
              }}
              placeholder="替换为"
              className="flex-1 min-w-0 h-7 px-2 rounded border border-border bg-bg text-[12.5px] outline-none focus:border-brand"
            />
            <button
              className={btn}
              disabled={index < 0}
              onClick={() => editor.commands.replaceCurrent(replacement)}
              title="替换当前（回车）"
            >
              替换
            </button>
            <button
              className={btn}
              disabled={!total}
              onClick={() => editor.commands.replaceAll(replacement)}
              title="全部替换（可 ⌘Z 一次撤销）"
            >
              全部替换
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** 「Aa」排版菜单：只改显示，不写进正文 */
function TypographyMenu({ prefs }: { prefs: EditorPrefs }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const seg = (active: boolean) =>
    `h-7 px-2.5 rounded text-[12px] border transition-colors ${
      active ? "border-brand bg-brand-soft text-brand" : "border-border text-text-soft hover:border-brand/50"
    }`;
  const row = "flex items-center gap-2";
  const label = "w-14 shrink-0 text-[11.5px] text-text-mute";

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        title="正文排版：字体、字号、行距、首行缩进、版心宽度、打字机模式"
        aria-label="正文排版"
        aria-expanded={open}
        className={`h-7 px-2 grid place-items-center rounded text-[12.5px] font-medium transition-colors ${
          open ? "bg-brand-soft text-brand" : "text-text-soft hover:bg-bg hover:text-text"
        }`}
      >
        Aa
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-50 w-[300px] bg-panel border border-border rounded-lg shadow-lg p-3 space-y-2.5">
          <div className={row}>
            <span className={label}>字体</span>
            {(Object.keys(FONT_STACKS) as Array<keyof typeof FONT_STACKS>).map((f) => (
              <button
                key={f}
                onClick={() => setEditorPrefs({ font: f })}
                className={seg(prefs.font === f)}
                style={{ fontFamily: FONT_STACKS[f].css }}
              >
                {FONT_STACKS[f].label}
              </button>
            ))}
          </div>
          <div className={row}>
            <span className={label}>字号</span>
            <button
              onClick={() => setEditorPrefs({ size: Math.max(12, prefs.size - 1) })}
              className={seg(false)}
              aria-label="字号减小"
            >
              A−
            </button>
            <span className="w-10 text-center text-[12px] tabular-nums">{prefs.size}px</span>
            <button
              onClick={() => setEditorPrefs({ size: Math.min(24, prefs.size + 1) })}
              className={seg(false)}
              aria-label="字号增大"
            >
              A+
            </button>
          </div>
          <div className={row}>
            <span className={label}>行距</span>
            {[1.6, 1.9, 2.2].map((v) => (
              <button key={v} onClick={() => setEditorPrefs({ lineHeight: v })} className={seg(prefs.lineHeight === v)}>
                {v === 1.6 ? "紧凑" : v === 1.9 ? "适中" : "宽松"}
              </button>
            ))}
          </div>
          <div className={row}>
            <span className={label}>段距</span>
            {[0, 0.6, 1.2].map((v) => (
              <button key={v} onClick={() => setEditorPrefs({ paraGap: v })} className={seg(prefs.paraGap === v)}>
                {v === 0 ? "无" : v === 0.6 ? "小" : "大"}
              </button>
            ))}
          </div>
          <div className={row}>
            <span className={label}>版心</span>
            {(Object.keys(WIDTHS) as Array<keyof typeof WIDTHS>).map((w) => (
              <button key={w} onClick={() => setEditorPrefs({ width: w })} className={seg(prefs.width === w)}>
                {WIDTHS[w].label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-[12px] text-text-soft cursor-pointer select-none">
            <Checkbox
              checked={prefs.indent}
              onChange={(checked) => setEditorPrefs({ indent: checked })}
              size="sm"
            />
            段首缩进两字（只是显示，不会往正文里加空格）
          </label>
          <label className="flex items-center gap-2 text-[12px] text-text-soft cursor-pointer select-none">
            <Checkbox
              checked={prefs.typewriter}
              onChange={(checked) => setEditorPrefs({ typewriter: checked })}
              size="sm"
            />
            打字机模式（正在写的那一行停在屏幕中上部）
          </label>
        </div>
      )}
    </div>
  );
}
