"use client";

import { setEditorPrefs, useEditorPrefs } from "@/lib/editor-prefs";
import { isComposingEnter } from "@/lib/ime";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  IconTarget,
  IconQuote,
  IconImage,
  IconRefresh,
  IconStuck,
  IconLightning,
  IconArrowRight,
  IconChevronDown,
} from "./icons";
import { StuckPanel } from "./StuckPanel";
import ChapterEditor, {
  type BubbleAIAction,
  type CollectTarget,
} from "./editor/ChapterEditor";
import { InspireCandidatesPopover, type InspireKind } from "./editor/InspireCandidatesPopover";
import type { Editor as TiptapEditor } from "@tiptap/react";
import type { ChapterDetail, ChapterStatus, ProseMirrorDoc } from "@/lib/api";
import {
  apiChapters,
  apiInspirations,
  apiMaterials,
  ssePathForTask,
} from "@/lib/api";
import type { SaveState } from "@/app/(work)/write/WriteShell";
import { useEditorAITask } from "@/lib/hooks/useEditorAITask";
import { createStreamingInserter } from "@/lib/streaming-insert";
import { aiWrittenChars } from "@/lib/ai-write-meter";
import { buildPlainTextIndex } from "@/lib/pm-plaintext";
import { formatApiError } from "@/lib/format-error";
import type { EditorAITaskType } from "@ai-novel/shared";

/** 与后端 enqueue-editor-task.ts 的 SELECTION_MAX_CHARS 对齐 */
const SELECTION_MAX_CHARS = 5000;
/** 与后端 UpdateChapterDto.goal 的 @Length(0, 1000) 对齐 */
const GOAL_MAX_CHARS = 1000;
/** 选区收藏落库前后端会静默 slice(0, 5000)，超了要先告诉用户 */
const COLLECT_MAX_CHARS = 5000;


type AITab = "suggest" | "rewrite" | "inspire" | "polish";

interface AICard {
  icon: React.ReactNode;
  iconBg: string;
  tag: string;
  desc: string;
  /** §19 真任务 type；不存在则按钮禁用（暂留） */
  taskType?: EditorAITaskType;
  accent?: boolean;
}

const aiTabPlaceholder: Record<AITab, string> = {
  // ⌘K 的监听只挂在桌面壳上，写作页按了什么都不会发生，不要在这里承诺
  // 输入了要求 = 改写光标所在段落（或选区）；留空回车 = 续写下一段。
  // 之前这里写「改进」，回车却跑续写——作者说「写得更阴森」，AI 在文末又接了一段
  suggest: "说说怎么改光标所在段落，如「写得更阴森」；留空回车则续写",
  rewrite: "描述你想续写的方向，例如「让父亲掀桌子」",
  inspire: "描述你的瓶颈，比如「想不到反派的反击」",
  // 作用域是"光标所在段落"（D24），不是整章
  polish: "默认润色光标所在段落；选中文字可指定范围",
};

const aiTabCards: Record<AITab, AICard[]> = {
  suggest: [
    {
      icon: <IconRefresh width={14} height={14} />,
      iconBg: "bg-brand-soft text-brand",
      tag: "继续写作",
      desc: "根据上下文智能续写下一段",
      taskType: "continue_paragraph",
      accent: true,
    },
    {
      icon: <IconLightning width={14} height={14} />,
      iconBg: "bg-orange-100 text-orange-500",
      tag: "增强冲突",
      desc: "提升当前段落的冲突浓度",
      taskType: "enhance_conflict",
    },
    {
      icon: <IconBookmarkSmall />,
      iconBg: "bg-pink-100 text-pink-500",
      tag: "埋下伏笔",
      desc: "为后续剧情埋下伏笔",
      taskType: "plant_foreshadow",
    },
    {
      icon: <IconStarSmall />,
      iconBg: "bg-yellow-100 text-yellow-500",
      tag: "增加爽点",
      desc: "提升爽点和情绪爆发",
      taskType: "add_excitement",
    },
    {
      icon: <IconRhythm />,
      iconBg: "bg-green-100 text-green-600",
      tag: "调整节奏",
      desc: "优化段落节奏和 pacing",
      taskType: "tune_pacing",
    },
    {
      icon: <IconBrushSmall />,
      iconBg: "bg-blue-100 text-blue-500",
      tag: "改写风格",
      desc: "调整文风或表达方式",
      taskType: "restyle",
    },
  ],
  rewrite: [
    {
      icon: <IconRefresh width={14} height={14} />,
      iconBg: "bg-brand-soft text-brand",
      tag: "续写下一段",
      // 这里不带 length，后端按 normal 处理（约 200 字）；
      // 要短/长请用下方续写条上的长度切换
      desc: "接着光标位置往下写约 200 字",
      taskType: "continue_paragraph",
      accent: true,
    },
    {
      icon: <IconArrowRight width={14} height={14} />,
      iconBg: "bg-orange-100 text-orange-500",
      tag: "续写到章末",
      desc: "一直写到达成本章目标字数",
      taskType: "continue_to_end",
    },
    {
      icon: <IconRhythm />,
      iconBg: "bg-blue-100 text-blue-500",
      tag: "多版本续写",
      desc: "一次出 3 个不同走向供挑选",
      taskType: "continue_variants",
    },
    {
      icon: <IconQuote width={14} height={14} />,
      iconBg: "bg-pink-100 text-pink-500",
      tag: "续写一段对话",
      desc: "强制以对话推进",
      taskType: "continue_dialog",
    },
    {
      icon: <IconLightning width={14} height={14} />,
      iconBg: "bg-yellow-100 text-yellow-500",
      tag: "续写一段动作",
      desc: "强制以动作 / 场景推进",
      taskType: "continue_action",
    },
    {
      icon: <IconBrushSmall />,
      iconBg: "bg-green-100 text-green-600",
      tag: "续写一段心理",
      desc: "强制以心理活动推进",
      taskType: "continue_psych",
    },
  ],
  inspire: [
    {
      icon: <IconStarSmall />,
      iconBg: "bg-brand-soft text-brand",
      tag: "给我 5 个开头",
      desc: "多版本第一段",
      taskType: "inspire_openings",
      accent: true,
    },
    {
      icon: <IconLightning width={14} height={14} />,
      iconBg: "bg-orange-100 text-orange-500",
      tag: "突发事件",
      desc: "抛出一个能搅局的意外",
      taskType: "inspire_event",
    },
    {
      icon: <IconStuck width={14} height={14} />,
      iconBg: "bg-pink-100 text-pink-500",
      tag: "反派出招",
      desc: "3 个反派候选与杀手锏",
      taskType: "inspire_villain",
    },
    {
      icon: <IconBookmarkSmall />,
      iconBg: "bg-blue-100 text-blue-500",
      tag: "配角加戏",
      desc: "5 个配角候选 + 钩子",
      taskType: "inspire_supporting",
    },
    {
      icon: <IconQuote width={14} height={14} />,
      iconBg: "bg-yellow-100 text-yellow-500",
      tag: "神来一笔",
      desc: "5 句可塞进文中的金句",
      taskType: "inspire_punchline",
    },
    {
      icon: <IconRhythm />,
      iconBg: "bg-green-100 text-green-600",
      tag: "反转建议",
      desc: "3 个反转 + 需要的伏笔",
      taskType: "inspire_twist",
    },
  ],
  polish: [
    {
      icon: <IconBrushSmall />,
      iconBg: "bg-brand-soft text-brand",
      tag: "整体润色",
      desc: "本段补血肉，扩 1.5-2.5 倍",
      taskType: "polish_full",
      accent: true,
    },
    {
      icon: <IconImage width={14} height={14} />,
      iconBg: "bg-pink-100 text-pink-500",
      tag: "加强画面感",
      desc: "本段添感官细节，可微涨",
      taskType: "polish_visual",
    },
    {
      icon: <IconRefresh width={14} height={14} />,
      iconBg: "bg-orange-100 text-orange-500",
      tag: "删水分",
      desc: "本段压缩到 50-70% 字数",
      taskType: "polish_compress",
    },
    {
      icon: <IconLightning width={14} height={14} />,
      iconBg: "bg-yellow-100 text-yellow-500",
      tag: "强化情绪",
      desc: "本段补内心 / 节奏，可微涨",
      taskType: "polish_emotion",
    },
    {
      icon: <IconStuck width={14} height={14} />,
      iconBg: "bg-blue-100 text-blue-500",
      tag: "修正 OOC",
      desc: "检查角色行为 / 语气是否符合设定",
      taskType: "polish_ooc",
    },
    {
      icon: <IconRhythm />,
      iconBg: "bg-green-100 text-green-600",
      tag: "统一风格",
      desc: "向作品风格基线对齐",
      taskType: "polish_style",
    },
  ],
};

/** 哪些 type 是 inspire（弹 popover） */
const INSPIRE_SET = new Set<EditorAITaskType>([
  "inspire_openings",
  "inspire_event",
  "inspire_villain",
  "inspire_supporting",
  "inspire_punchline",
  "inspire_twist",
]);
/** 哪些 type 是流式 replace（rewrite + polish + bubble） */
const REPLACE_SET = new Set<EditorAITaskType>([
  "enhance_conflict",
  "add_excitement",
  "tune_pacing",
  "restyle",
  "plant_foreshadow",
  "bubble_rewrite",
  "polish_full",
  "polish_visual",
  "polish_compress",
  "polish_emotion",
  "polish_ooc",
  "polish_style",
]);

/**
 * 允许从「我卡住了」派发的 type 白名单。
 * 建议里的 `action.taskType` 是 LLM 直接输出的字符串，schema 只约束了它是 string，
 * 不校验就执行等于让模型决定跑哪个任务（拼错则后端 400，前端还得再报一次错）。
 */
const DISPATCHABLE_TYPES: Set<string> = new Set<string>([
  ...Object.values(aiTabCards).flatMap((cards) =>
    cards.map((c) => c.taskType).filter((t): t is EditorAITaskType => !!t),
  ),
  ...REPLACE_SET,
]);

const inspireKindOf = (t: EditorAITaskType): InspireKind | null => {
  if (INSPIRE_SET.has(t)) return t as InspireKind;
  // A.2.2 多版本续写：同样走候选弹层（items = variants）
  if (t === "continue_variants") return "continue_variants";
  return null;
};

interface EditorProps {
  /** §19.5：让 Editor 直接跑 hook，所以需要 workId */
  workId?: string;
  chapter: ChapterDetail | null;
  loading?: boolean;
  saveState?: SaveState;
  /** 第二个参数是这份正文的归属章节（切章竞态下与"当前章"可能不同） */
  onDocChange?: (doc: ProseMirrorDoc, chapterId?: string) => void;
  /** M3.4：把 Tiptap editor 实例上抛给 WriteShell（用于 AI 流式插入） */
  onEditorReady?: (editor: TiptapEditor | null) => void;
  /** 保存"本章目标"。失败时抛错让本组件处理。 */
  onSaveGoal?: (goal: string | null) => Promise<void>;
  /** 保存章节标题。失败时抛错让本组件处理。 */
  onSaveTitle?: (title: string) => Promise<void>;
  /** 保存章节状态(草稿/写作中/已完成)。失败时抛错让本组件处理。 */
  onSaveStatus?: (status: ChapterStatus) => Promise<void>;
  /** 摘要生成完成后让 WriteShell 重拉摘要字段（保留 contentJson 引用） */
  onRefreshSummary?: () => Promise<void>;
  /**
   * 替换类 AI 任务（rewrite / polish / bubble）发起前存一份版本快照。
   * 由 WriteShell 实现：先 flushPending 落盘，再建快照，保证存下的是当前正文。
   */
  onSnapshotBeforeAi?: (taskType: string) => Promise<void>;
  /** 打开版本历史面板 */
  onOpenRevisions?: () => void;
  /** 光标移到另一场（右栏场景列表据此高亮当前场） */
  onCurrentSceneChange?: (sceneId: string) => void;
  /** 第 1 场标题（有分场或已命名时显示在正文顶部，与后续 sceneBreak 视觉统一） */
  firstSceneTitle?: string | null;
  /** 清空第 1 场的信息；没有信息可清时不传 */
  onDeleteFirstScene?: () => void;
  /** 冲突「放弃本地」强制重置编辑器内容的信号（透传 ChapterEditor） */
  docEpoch?: number;
  /** 专注模式：隐藏标题区与 AI 助手，正文占满；底部续写条与「我卡住了」保留 */
  focusMode?: boolean;
  /** 切换专注模式 */
  onToggleFocusMode?: () => void;
  /**
   * 放进底部状态栏中间的内容（写作页放 AI 续写条）。
   * 之前续写条是编辑器下面单独一张卡，加上状态栏和 AI 助手一共三行，正文只剩一半高度。
   */
  statusSlot?: React.ReactNode;
}

const AI_PANEL_LS_KEY = "ai-novel:editor-ai-panel-expanded";

export function Editor({
  workId,
  chapter,
  loading,
  saveState,
  onDocChange,
  onEditorReady,
  onSaveGoal,
  onSaveTitle,
  onSaveStatus,
  onRefreshSummary,
  onSnapshotBeforeAi,
  onOpenRevisions,
  onCurrentSceneChange,
  firstSceneTitle,
  onDeleteFirstScene,
  docEpoch,
  focusMode,
  onToggleFocusMode,
  statusSlot,
}: EditorProps) {
  const [activeAITab, setActiveAITab] = useState<AITab>("suggest");
  const [stuckOpen, setStuckOpen] = useState(false);
  const [wordCount, setWordCount] = useState(chapter?.wordCount ?? 0);
  const [selectionChars, setSelectionChars] = useState(0);
  const editorPrefs = useEditorPrefs();
  const [editingTarget, setEditingTarget] = useState(false);
  const [hint, setHint] = useState("");
  const hintInputRef = useRef<HTMLInputElement | null>(null);
  // AI 相关的可见反馈：任务失败、写入被拒绝、以及被中止的原因。
  // 24 张卡 / BubbleMenu / 卡住面板派发的任务全部汇总到这一行。
  const [aiNotice, setAiNotice] = useState<{
    text: string;
    tone: "warn" | "danger";
  } | null>(null);
  const notify = useCallback(
    (text: string | null, tone: "warn" | "danger" = "warn") => {
      setAiNotice(text ? { text, tone } : null);
    },
    [],
  );

  // 3.2.5 输入速度：滑动 60s 窗口内的净增字数（字/分钟）。
  // 每个采样点同时记下"至今 AI 写了多少"，算增量时减掉——
  // 否则一次 180 字的续写会报出 278 字/分，而作者一个键都没敲。
  const speedSamplesRef = useRef<Array<{ t: number; wc: number; ai: number }>>(
    [],
  );
  const [typingSpeed, setTypingSpeed] = useState(0);
  useEffect(() => {
    const samples = speedSamplesRef.current;
    samples.push({ t: Date.now(), wc: wordCount, ai: aiWrittenChars() });
    const recompute = () => {
      const now = Date.now();
      while (samples.length > 0 && now - samples[0].t > 60_000) samples.shift();
      if (samples.length < 2) {
        setTypingSpeed(0);
        return;
      }
      const delta =
        wordCount - samples[0].wc - (aiWrittenChars() - samples[0].ai);
      const spanMin = (now - samples[0].t) / 60_000;
      setTypingSpeed(
        delta > 0 && spanMin > 0.05 ? Math.round(delta / spanMin) : 0,
      );
    };
    recompute();
    // 停笔后没有新的 wordCount，effect 不会再跑：靠这个 interval 让窗口自然滑空，
    // 否则速度会永远冻结在最后一次算出来的值上
    const timer = setInterval(recompute, 5_000);
    return () => clearInterval(timer);
  }, [wordCount]);
  useEffect(() => {
    // 切章清零
    speedSamplesRef.current = [];
    setTypingSpeed(0);
  }, [chapter?.id]);
  // AI 助手区折叠态：默认折叠（true=展开），从 localStorage 读
  const [aiExpanded, setAiExpanded] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const v = window.localStorage.getItem(AI_PANEL_LS_KEY);
      if (v === "1") setAiExpanded(true);
    } catch {
      // ignore
    }
  }, []);
  const toggleAiExpanded = useCallback(() => {
    setAiExpanded((v) => {
      const next = !v;
      try {
        window.localStorage.setItem(AI_PANEL_LS_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // 本章目标编辑态
  const [goalEditing, setGoalEditing] = useState(false);
  const [goalDraft, setGoalDraft] = useState("");
  const [goalSaving, setGoalSaving] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);
  const goalTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // 章节标题编辑态
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [titleSaving, setTitleSaving] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  // 编辑器实例（既上抛父级，又自留一份用于 AI 流式插入 / 替换 / 选区取值）
  const editorRef = useRef<TiptapEditor | null>(null);
  const handleEditorReady = useCallback(
    (e: TiptapEditor | null) => {
      editorRef.current = e;
      onEditorReady?.(e);
    },
    [onEditorReady],
  );

  /**
   * §19.5 把 ProseMirror 范围 [pmFrom, pmTo] 映射到 plainText 偏移。
   * worker 是按 `Chapter.plainText.slice(from, to)` 取"用户选中的文字"的，
   * 所以这里必须用与后端 pmToPlainText 完全同口径的换算（见 lib/pm-plaintext.ts）。
   */
  const pmRangeToPlain = useCallback(
    (pmFrom: number, pmTo: number): { from: number; to: number } => {
      const ed = editorRef.current;
      if (!ed) return { from: 0, to: 0 };
      const index = buildPlainTextIndex(ed.state.doc);
      return { from: index.offsetAt(pmFrom), to: index.offsetAt(pmTo) };
    },
    [],
  );

  /**
   * §19.5 解析 rewrite/polish 的"作用范围"：
   *   - 用户有真选区 → 用真选区
   *   - 否则 → 取光标所在段落 node 的 PM 范围
   * 返回 ProseMirror 范围 + 对应的 plainText 偏移（给 worker）。
   */
  const resolveReplaceRange = useCallback(():
    | { pmFrom: number; pmTo: number; plain: { from: number; to: number } }
    | null => {
    const ed = editorRef.current;
    if (!ed) return null;
    const sel = ed.state.selection;
    let pmFrom: number;
    let pmTo: number;
    if (!sel.empty) {
      pmFrom = sel.from;
      pmTo = sel.to;
    } else {
      // 段落兜底：取光标所在 block 节点的 inner range
      const $pos = sel.$from;
      const depth = $pos.depth;
      const start = depth > 0 ? $pos.start(depth) : 0;
      const end = depth > 0 ? $pos.end(depth) : ed.state.doc.content.size;
      pmFrom = start;
      pmTo = end;
    }
    if (pmTo <= pmFrom) return null;
    return { pmFrom, pmTo, plain: pmRangeToPlain(pmFrom, pmTo) };
  }, [pmRangeToPlain]);

  /**
   * 替换式任务（rewrite / polish / bubble）的写入令牌。
   * - `chapterId`：坐标只在这一章里有意义
   * - `original`：发起时范围内的原文，落笔前比对，正文被改动过就不动它
   */
  const replaceRangeRef = useRef<{
    chapterId: string;
    pmFrom: number;
    pmTo: number;
    original: string;
  } | null>(null);
  // 替换式任务全程只缓冲，收到终态才一次性写回：
  // 中途失败 / 取消 / 切章都不会留下"原文已删、只剩半截 AI 残篇"。
  const replaceBufferRef = useRef("");

  // 候选弹层
  const [popover, setPopover] = useState<{
    kind: InspireKind;
    items: unknown[];
  } | null>(null);

  // 流式插入器：处理 \n\n → 段落分隔，避免 AI 输出被挤成一坨
  const inserterRef = useRef<ReturnType<typeof createStreamingInserter> | null>(
    null,
  );
  if (!inserterRef.current) {
    inserterRef.current = createStreamingInserter(() => editorRef.current);
  }

  /** 一次事务替换掉令牌范围（= 单步撤销）；坐标或归属对不上就拒绝落笔 */
  const applyReplacement = useCallback(
    (text: string, currentChapterId: string | undefined): string | null => {
      const token = replaceRangeRef.current;
      const ed = editorRef.current;
      replaceRangeRef.current = null;
      replaceBufferRef.current = "";
      if (!token || !ed) return "编辑器未就绪，本次改写结果未写入";
      // AI 是异步写回的：章节已切走时落笔就是改到别人的正文上
      if (token.chapterId !== currentChapterId) {
        return "已切换章节，本次改写结果未写入";
      }
      const paragraphs = text
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (paragraphs.length === 0) return "AI 未返回可用内容，正文未改动";
      // 生成期间用户又编辑过，坐标已经漂了：宁可丢掉结果也不能盖错位置
      if (
        token.pmTo > ed.state.doc.content.size ||
        ed.state.doc.textBetween(token.pmFrom, token.pmTo, "\n", "") !==
          token.original
      ) {
        return "正文在生成期间被改动，本次改写结果未写入";
      }
      // 用一次 insertContentAt 覆盖整个范围。
      // 不能写成"先 deleteSelection，再循环 splitBlock + insertContent"：
      // 删除后文档变短，链上后续命令仍按删除前的坐标定位，会抛
      // RangeError: Position N out of range。
      // 传 ProseMirror 节点而不是字符串，正文里的 <未完待续> 之类也不会被当成 HTML 吃掉。
      ed.chain()
        .focus()
        .insertContentAt(
          { from: token.pmFrom, to: token.pmTo },
          paragraphs.map((p) => ({
            type: "paragraph",
            content: [{ type: "text", text: p }],
          })),
        )
        .run();
      return null;
    },
    [],
  );

  /** 中止：替换式任务只需丢掉缓冲，正文自始至终没被动过 */
  const discardReplace = useCallback((): boolean => {
    const had = replaceRangeRef.current !== null;
    replaceRangeRef.current = null;
    replaceBufferRef.current = "";
    return had;
  }, []);

  const ai = useEditorAITask({
    workId,
    chapterId: chapter?.id,
    onDelta: (delta) => {
      // 替换式：先攒着，成功了才一次性落到正文
      if (replaceRangeRef.current) {
        replaceBufferRef.current += delta;
        return;
      }
      if (!editorRef.current) return;
      inserterRef.current?.push(delta);
    },
    onSucceeded: (output) => {
      const o =
        output && typeof output === "object"
          ? (output as { items?: unknown[]; variants?: unknown[]; text?: string })
          : null;
      if (replaceRangeRef.current) {
        notify(
          applyReplacement(o?.text ?? replaceBufferRef.current, chapter?.id),
        );
        return;
      }
      inserterRef.current?.flush();
      // inspire：output 是 { items }；continue_variants：{ variants }
      const list = o?.items ?? o?.variants;
      if (list) {
        setPopover((p) => (p ? { ...p, items: list } : p));
      }
    },
    onFailed: (code, message) => {
      const wasReplace = discardReplace();
      const written = inserterRef.current?.inserted() ?? 0;
      inserterRef.current?.reset();
      // inspire 失败时"正在生成候选…"浮层要一起收掉，否则它会凭空消失/悬着
      setPopover(null);
      notify(
        wasReplace
          ? `改写失败：${message}（正文未改动）`
          : written > 0
            ? `${message}（已写入的 ${written} 字保留在正文中，⌘Z 可撤销）`
            : message,
        "danger",
      );
      // code 对用户没意义，但排查时有用
      if (process.env.NODE_ENV !== "production") console.warn("[ai-task]", code, message);
    },
    onCancelled: (reason) => {
      const wasReplace = discardReplace();
      const written = inserterRef.current?.inserted() ?? 0;
      inserterRef.current?.reset();
      setPopover(null);
      if (reason === "chapter_changed") {
        notify("已切换章节，AI 写入已停止");
      } else if (wasReplace) {
        notify("已取消，正文未改动");
      } else if (written > 0) {
        notify(`已取消，已写入的 ${written} 字保留在正文中（⌘Z 可撤销）`);
      }
    },
  });

  const running = ai.busy;
  const blocked = ai.busyElsewhere;

  // 派发任务
  const runTask = useCallback(
    (taskType: EditorAITaskType, opts?: { hintOverride?: string }) => {
      if (!chapter || !workId) return;
      if (running || blocked) {
        notify("已有 AI 任务在运行，请等它结束或先取消");
        return;
      }
      const ed = editorRef.current;
      const finalHint = opts?.hintOverride ?? hint.trim();

      // 无条件作废上一次的替换令牌：取消 / 失败 / 切章都可能留下陈旧坐标，
      // 拿它去替换会盖掉一段用户没选中、甚至属于别的章的正文。
      replaceRangeRef.current = null;
      replaceBufferRef.current = "";
      notify(null);
      // 归零"本次已写入多少字"，否则失败提示会把上一个任务写的字数算进来
      // 续写类从新段落开始；改写/润色是替换，不能多断段
      inserterRef.current?.begin({
        asNewParagraph: taskType.startsWith("continue_"),
      });

      if (taskType === "bubble_rewrite" && !finalHint) {
        notify("请先描述你想要的改动，再提交自由改写");
        return;
      }

      // 决定 selection / cursorOffset
      let selection: { from: number; to: number } | undefined;
      let cursorOffset: number | undefined;

      if (REPLACE_SET.has(taskType)) {
        // rewrite / polish / bubble：精确解析 ProseMirror 范围 + plainText 偏移
        const r = resolveReplaceRange();
        if (!r || !ed) {
          // 光标停在空段落：不带 selection 发出去的话，worker 会兜底选中整章，
          // 整章重写版又会被插到光标处，正文当场翻倍。这里直接拦下。
          notify("请先选中要修改的文字，或把光标放进一个非空段落");
          return;
        }
        if (r.plain.to - r.plain.from > SELECTION_MAX_CHARS) {
          // 后端同样会拒（AI_SELECTION_TOO_LONG），前置拦下省一次往返
          notify(
            `选中的文字有 ${r.plain.to - r.plain.from} 字，超过单次 ${SELECTION_MAX_CHARS} 字上限，请缩小选区`,
          );
          return;
        }
        selection = r.plain;
        replaceRangeRef.current = {
          chapterId: chapter.id,
          pmFrom: r.pmFrom,
          pmTo: r.pmTo,
          original: ed.state.doc.textBetween(r.pmFrom, r.pmTo, "\n", ""),
        };
        // 替换类任务会把这段原文整段盖掉，落笔前先留一份可回滚的快照。
        // 交给 WriteShell 是因为它持有 flushPending：不先落盘的话，
        // 快照存下来的会是"用户最近几秒输入之前"的旧内容。
        void onSnapshotBeforeAi?.(taskType);
      } else if (taskType.startsWith("continue_")) {
        // continue_*：用 plainText 偏移（与后端 pmToPlainText 同口径）
        if (ed) {
          cursorOffset = buildPlainTextIndex(ed.state.doc).offsetAt(
            ed.state.selection.from,
          );
        }
      }

      // inspire：弹 popover skeleton
      const kind = inspireKindOf(taskType);
      if (kind) {
        setPopover({ kind, items: [] });
      }

      ai.run({
        type: taskType,
        selection,
        cursorOffset,
        hint: finalHint || undefined,
      });
      setHint("");
    },
    [
      chapter,
      workId,
      running,
      blocked,
      hint,
      ai,
      resolveReplaceRange,
      notify,
      onSnapshotBeforeAi,
    ],
  );

  const handleBubbleAI = useCallback(
    (action: BubbleAIAction, hint?: string) => {
      runTask(action, { hintOverride: hint });
    },
    [runTask],
  );

  // M7.4b：选区收藏 → 灵感库（custom/selection）或素材库（scene/prop/dialog）
  const handleCollectSelection = useCallback(
    async (target: CollectTarget) => {
      const ed = editorRef.current;
      if (!ed) throw new Error("editor not ready");
      const sel = ed.state.selection;
      const text = ed.state.doc.textBetween(sel.from, sel.to, "\n", "").trim();
      if (!text) throw new Error("请先选中要收藏的文字");
      if (text.length > COLLECT_MAX_CHARS) {
        // 后端会静默 slice(0, 5000)，落库后用户看不出内容被截了
        notify(
          `选中内容 ${text.length} 字，超过收藏上限 ${COLLECT_MAX_CHARS} 字，请缩小选区`,
        );
        throw new Error("选区过长");
      }
      const title = text.length > 20 ? text.slice(0, 20) + "…" : text;
      if (target === "inspiration") {
        await apiInspirations.create({
          workId: workId ?? null,
          kind: "custom",
          title,
          content: text,
          source: "selection",
        });
      } else {
        await apiMaterials.create({
          workId: workId ?? null,
          kind: target,
          title,
          content: text,
        });
      }
    },
    [workId, notify],
  );

  // 候选弹层"插入光标处"
  const insertAtCursor = useCallback((text: string) => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.commands.insertContent(text);
  }, []);

  // chapter 对象刷新（含自动保存回写新 version）时同步服务端字数
  useEffect(() => {
    if (chapter) setWordCount(chapter.wordCount);
  }, [chapter]);

  // 仅在真正切换章节时：关弹层 + 关闭目标/标题编辑态。
  // 不能依赖整个 chapter 对象——自动保存成功会刷新引用，
  // 否则 inspire 弹层会在写作过程中被保存动作莫名关掉。
  useEffect(() => {
    setPopover(null);
    setGoalEditing(false);
    setGoalError(null);
    setTitleEditing(false);
    setTitleError(null);
    setAiNotice(null);
    // 上一章遗留的替换坐标在新章里指向的是完全无关的位置
    replaceRangeRef.current = null;
    replaceBufferRef.current = "";
    inserterRef.current?.reset();
  }, [chapter?.id]);

  const startEditTitle = useCallback(() => {
    if (!onSaveTitle || !chapter) return;
    setTitleDraft(chapter.title);
    setTitleError(null);
    setTitleEditing(true);
    setTimeout(() => {
      const el = titleInputRef.current;
      if (el) {
        el.focus();
        el.select();
      }
    }, 0);
  }, [chapter, onSaveTitle]);

  const cancelEditTitle = useCallback(() => {
    setTitleEditing(false);
    setTitleError(null);
  }, []);

  const submitEditTitle = useCallback(async () => {
    if (!onSaveTitle || !chapter) {
      setTitleEditing(false);
      return;
    }
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleError("标题不能为空");
      return;
    }
    if (trimmed === chapter.title) {
      setTitleEditing(false);
      return;
    }
    setTitleSaving(true);
    setTitleError(null);
    try {
      await onSaveTitle(trimmed);
      setTitleEditing(false);
    } catch (e) {
      setTitleError(formatApiError(e, { fallback: "标题保存失败" }));
    } finally {
      setTitleSaving(false);
    }
  }, [chapter, titleDraft, onSaveTitle]);

  const startEditGoal = useCallback(() => {
    setGoalDraft(chapter?.goal ?? "");
    setGoalError(null);
    setGoalEditing(true);
    setTimeout(() => {
      const el = goalTextareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 0);
  }, [chapter?.goal]);

  const cancelEditGoal = useCallback(() => {
    setGoalEditing(false);
    setGoalError(null);
  }, []);

  const submitEditGoal = useCallback(async () => {
    if (!onSaveGoal || !chapter) {
      setGoalEditing(false);
      return;
    }
    const trimmed = goalDraft.trim();
    const next = trimmed.length === 0 ? null : trimmed;
    if ((chapter.goal ?? null) === next) {
      setGoalEditing(false);
      return;
    }
    setGoalSaving(true);
    setGoalError(null);
    try {
      await onSaveGoal(next);
      setGoalEditing(false);
    } catch (e) {
      setGoalError(formatApiError(e, { fallback: "本章目标保存失败" }));
    } finally {
      setGoalSaving(false);
    }
  }, [chapter, goalDraft, onSaveGoal]);

  return (
    <div className="flex-1 flex flex-col bg-panel rounded-xl shadow-sm overflow-hidden min-w-0 min-h-0 relative">
      {/* 章节标题区（专注模式下隐藏） */}
      {!focusMode && (
      <div className="px-8 pt-6 pb-3">
        <div className="flex items-center gap-3">
          {titleEditing && chapter ? (
            <div className="flex-1 flex items-center gap-2 min-w-0">
              <input
                ref={titleInputRef}
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancelEditTitle();
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    // 中文输入法用回车上屏候选词，这一下不能当"提交"
                    if (isComposingEnter(e)) return;
                    void submitEditTitle();
                  }
                }}
                onBlur={() => void submitEditTitle()}
                disabled={titleSaving}
                maxLength={60}
                placeholder="章节标题"
                className="flex-1 min-w-0 text-[22px] font-semibold tracking-tight bg-panel border border-brand/40 rounded-md px-2 py-0.5 outline-none focus:border-brand disabled:opacity-60"
              />
              {titleError && (
                <span className="text-[12px] text-danger shrink-0">
                  {titleError}
                </span>
              )}
            </div>
          ) : (
            <h1
              className={`flex-1 min-w-0 truncate text-[22px] font-semibold tracking-tight ${
                chapter && onSaveTitle
                  ? "cursor-text rounded px-1 -mx-1 hover:bg-bg/60 transition-colors"
                  : ""
              }`}
              onClick={chapter && onSaveTitle ? startEditTitle : undefined}
              title={
                chapter && onSaveTitle ? "点击编辑章节标题" : undefined
              }
            >
              {chapter?.title ?? (loading ? "加载中…" : "未选择章节")}
            </h1>
          )}
          {loading && chapter && (
            <span className="shrink-0 text-[11.5px] text-text-mute whitespace-nowrap">
              正在载入本章…
            </span>
          )}
          {chapter && (
            // key：徽章自己持有 SSE 与 90s 超时定时器，切章必须整个重建，
            // 否则上一章的超时会把"生成失败"打到新章头上
            <SummaryBadge
              key={chapter.id}
              chapter={chapter}
              wordCount={wordCount}
              onRefresh={onRefreshSummary}
            />
          )}
          {chapter && onOpenRevisions && (
            <button
              type="button"
              onClick={onOpenRevisions}
              title="版本历史：AI 改写前会自动存档，可随时回到之前的稿子"
              className="h-6 px-2 rounded-md border border-border text-[11px] text-text-mute hover:text-brand hover:border-brand transition-colors whitespace-nowrap shrink-0"
            >
              版本
            </button>
          )}
          {chapter && onSaveStatus && (
            <ChapterStatusBadge
              status={chapter.status}
              onChange={onSaveStatus}
            />
          )}
        </div>
        {chapter && (chapter.goal || goalEditing) && (
          <div
            className={`mt-3 flex gap-2 px-3 py-2 bg-brand-50 rounded-lg text-[12.5px] ${
              goalEditing ? "items-start" : "items-center"
            }`}
          >
            <IconTarget
              width={14}
              height={14}
              className={`text-brand shrink-0 ${goalEditing ? "mt-0.5" : ""}`}
            />
            {goalEditing ? (
              <div className="flex-1 min-w-0">
                <span className="font-medium text-text">本章目标：</span>
                <div className="mt-1.5">
                  <textarea
                    ref={goalTextareaRef}
                    value={goalDraft}
                    onChange={(e) => setGoalDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        cancelEditGoal();
                      } else if (
                        e.key === "Enter" &&
                        (e.metaKey || e.ctrlKey)
                      ) {
                        e.preventDefault();
                        void submitEditGoal();
                      }
                    }}
                    disabled={goalSaving}
                    placeholder="例如：主角第一次见到反派,埋下血仇"
                    rows={3}
                    maxLength={GOAL_MAX_CHARS}
                    className="w-full bg-panel border border-brand/40 rounded-md px-2 py-1.5 text-[12.5px] text-text outline-none focus:border-brand resize-y disabled:opacity-60"
                  />
                  <div className="mt-1.5 flex items-center gap-2 text-[11.5px]">
                    <button
                      onClick={() => void submitEditGoal()}
                      disabled={goalSaving}
                      className="px-2.5 h-7 rounded-md bg-brand hover:bg-brand-strong text-white font-medium disabled:opacity-60"
                    >
                      {goalSaving ? "保存中…" : "保存"}
                    </button>
                    <button
                      onClick={cancelEditGoal}
                      disabled={goalSaving}
                      className="px-2.5 h-7 rounded-md text-text-soft hover:bg-border-soft"
                    >
                      取消
                    </button>
                    <span className="text-text-mute">
                      ⌘/Ctrl+Enter 保存 · Esc 取消
                    </span>
                    <span
                      className={`text-text-mute ${
                        goalDraft.length >= GOAL_MAX_CHARS ? "text-warn" : ""
                      }`}
                    >
                      {goalDraft.length}/{GOAL_MAX_CHARS}
                    </span>
                    {goalError && (
                      <span className="text-danger ml-auto">{goalError}</span>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="flex-1 min-w-0 truncate text-text-soft"
                title={chapter.goal ?? ""}
              >
                <span className="font-medium text-text">本章目标：</span>
                {chapter.goal}
              </div>
            )}
            {!goalEditing && (
              <button
                onClick={startEditGoal}
                className="text-brand hover:underline shrink-0 text-[12px]"
              >
                编辑
              </button>
            )}
            <span
              className={`text-text-mute shrink-0 ${
                goalEditing ? "mt-0.5" : ""
              }`}
            >
              {wordCount.toLocaleString()}字
            </span>
          </div>
        )}
        {chapter && !chapter.goal && !goalEditing && (
          <div className="mt-3">
            <button
              onClick={startEditGoal}
              className="inline-flex items-center gap-1.5 text-[12px] text-text-mute hover:text-brand"
            >
              <IconTarget width={13} height={13} />
              添加本章目标
            </button>
          </div>
        )}
      </div>
      )}

      {chapter ? (
        <ChapterEditor
          chapterId={chapter.id}
          initialDoc={chapter.contentJson}
          docEpoch={docEpoch}
          editable={!loading}
          onWordCountChange={setWordCount}
          onDocChange={onDocChange}
          onEditorReady={handleEditorReady}
          onCurrentSceneChange={onCurrentSceneChange}
          firstSceneTitle={firstSceneTitle}
          onDeleteFirstScene={onDeleteFirstScene}
          onBubbleAI={handleBubbleAI}
          onCollectSelection={handleCollectSelection}
          focusMode={focusMode}
          onToggleFocusMode={onToggleFocusMode}
          onSelectionChars={setSelectionChars}
        />
      ) : (
        <div className="flex-1 grid place-items-center text-text-mute text-[13px]">
          {loading ? "正在加载章节内容…" : "请在左侧选择一个章节"}
        </div>
      )}

      {/* AI 助手区（同卡内分隔）；专注模式只留正文 */}
      <div className={`border-t border-border-soft ${focusMode ? "hidden" : ""}`}>
          {/* 行 1：助手 tabs + hint 输入框 + accent 主按钮 + 展开箭头（折叠态全部一行） */}
          <div className="px-6 pt-3 pb-2 flex items-center gap-2 whitespace-nowrap">
            <span className="flex items-center gap-1 text-[12.5px] font-medium text-text shrink-0">
              <IconLightning width={14} height={14} className="text-brand" />
              AI助手
            </span>
            {(["suggest", "rewrite", "inspire", "polish"] as const).map((k) => {
              const labels = {
                suggest: "建议",
                rewrite: "续写",
                inspire: "灵感",
                polish: "润色",
              };
              const active = activeAITab === k;
              return (
                <button
                  key={k}
                  onClick={() => setActiveAITab(k)}
                  className={`px-2 py-1 text-[12.5px] rounded-md transition-colors shrink-0 ${
                    active
                      ? "bg-brand-soft text-brand font-medium"
                      : "text-text-soft hover:text-text"
                  }`}
                >
                  {labels[k]}
                </button>
              );
            })}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                // 建议 Tab：有要求就按要求改写当前段落，空着才续写
                if (activeAITab === "suggest" && hint.trim()) {
                  runTask("bubble_rewrite");
                  return;
                }
                const accent = aiTabCards[activeAITab].find((c) => c.accent);
                if (!accent?.taskType) return;
                // 回车是最容易误触的入口，而润色 Tab 的主按钮是破坏性的
                // polish_full：空提示词直接跑 = 光标所在段落被悄悄重写
                if (!hint.trim() && REPLACE_SET.has(accent.taskType)) {
                  notify("请先描述你想要的改动，或直接点下方对应的卡片");
                  hintInputRef.current?.focus();
                  return;
                }
                runTask(accent.taskType);
              }}
              className="flex-1 min-w-0 flex items-center gap-2 bg-panel border border-border rounded-lg px-3 py-1.5 text-[12.5px] focus-within:border-brand"
            >
              <input
                ref={hintInputRef}
                value={hint}
                onChange={(e) => setHint(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && isComposingEnter(e)) {
                    // 阻止 keydown 的默认行为即可拦下表单的隐式提交
                    e.preventDefault();
                  }
                }}
                placeholder={aiTabPlaceholder[activeAITab]}
                disabled={running || blocked || !chapter || !workId}
                className="flex-1 min-w-0 bg-transparent outline-none placeholder:text-text-mute disabled:opacity-50"
              />
              {running && (
                <span className="flex items-center gap-1 text-[11px] text-text-mute shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-brand animate-pulse" />
                  {ai.state.kind === "starting"
                    ? "等待中"
                    : ai.state.kind === "streaming" && ai.state.accumulated > 0
                      ? `生成中 ${ai.state.accumulated} 字`
                      : "生成中"}
                  <button
                    type="button"
                    onClick={() => ai.cancel()}
                    className="ml-1 text-text-mute hover:text-danger underline"
                  >
                    取消
                  </button>
                </span>
              )}
            </form>
            <button
              onClick={toggleAiExpanded}
              title={aiExpanded ? "收起" : "展开 6 张快捷卡"}
              className="shrink-0 w-7 h-7 grid place-items-center rounded text-text-soft hover:bg-bg hover:text-text transition-colors"
            >
              <IconChevronDown
                width={14}
                height={14}
                className={`transition-transform ${aiExpanded ? "rotate-180" : ""}`}
              />
            </button>
          </div>

          {aiNotice && (
            <div
              role="status"
              className={`px-6 pb-2 flex items-start gap-2 text-[11.5px] ${
                aiNotice.tone === "danger" ? "text-danger" : "text-warn"
              }`}
            >
              <span className="flex-1 min-w-0">{aiNotice.text}</span>
              <button
                type="button"
                onClick={() => setAiNotice(null)}
                aria-label="关闭提示"
                className="shrink-0 text-text-mute hover:text-text"
              >
                ×
              </button>
            </div>
          )}

          {/* 卡片网格 2x3：仅在展开态显示 */}
          {aiExpanded && (
            <div className="px-6 pb-3 grid grid-cols-3 gap-2">
              {aiTabCards[activeAITab].map((c, i) => {
                const disabled =
                  !c.taskType || running || blocked || !chapter || !workId;
                return (
                  <button
                    key={i}
                    onClick={() => c.taskType && runTask(c.taskType)}
                    disabled={disabled}
                    title={
                      !c.taskType
                        ? "暂未开放"
                        : running
                          ? "正在生成，请先等它结束或取消"
                          : blocked
                            ? "下方 AI 续写条 / 卡住面板正在跑任务"
                            : c.desc
                    }
                    className="group flex items-center gap-2 px-2.5 py-2 bg-panel border border-border rounded-lg hover:border-brand hover:shadow-sm transition-all text-left disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:border-border disabled:hover:shadow-none"
                  >
                    <div
                      className={`w-7 h-7 rounded-lg grid place-items-center shrink-0 ${c.iconBg}`}
                    >
                      {c.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[12.5px] font-medium text-text leading-tight truncate">
                        {c.tag}
                      </div>
                      <div className="text-[10.5px] text-text-mute mt-0.5 truncate">
                        {c.desc}
                      </div>
                    </div>
                    {c.accent && (
                      <div className="w-5 h-5 rounded-full bg-brand grid place-items-center text-white shrink-0">
                        <IconArrowRight width={11} height={11} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

      {/* 底部状态栏（专注模式也保留） */}
      <div className="px-5 min-h-10 py-1.5 border-t border-border-soft flex items-center text-[12px] text-text-soft">
        {/* 本章字数 / 目标：点数字改目标（每台设备各自记） */}
        <span className="flex items-center gap-1.5 whitespace-nowrap shrink-0" title="本章字数 / 单章目标，点目标数字可修改">
          <span>本章 {wordCount.toLocaleString()}</span>
          <span className="text-text-mute">/</span>
          {editingTarget ? (
            <input
              autoFocus
              type="number"
              min={500}
              max={50000}
              step={500}
              defaultValue={editorPrefs.chapterTarget}
              onBlur={(e) => {
                const v = parseInt(e.target.value, 10);
                if (Number.isFinite(v) && v >= 100) setEditorPrefs({ chapterTarget: Math.min(50000, v) });
                setEditingTarget(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setEditingTarget(false);
              }}
              className="w-16 h-5 px-1 rounded border border-brand bg-panel text-[11.5px] outline-none"
            />
          ) : (
            <button
              onClick={() => setEditingTarget(true)}
              className="text-text-mute hover:text-brand hover:underline"
            >
              {editorPrefs.chapterTarget.toLocaleString()} 字
            </button>
          )}
          <span className="w-12 h-1 rounded-full bg-border overflow-hidden">
            <span
              className={`block h-full rounded-full ${
                wordCount >= editorPrefs.chapterTarget ? "bg-success" : "bg-brand"
              }`}
              style={{ width: `${Math.min(100, (wordCount / Math.max(1, editorPrefs.chapterTarget)) * 100)}%` }}
            />
          </span>
        </span>
        {selectionChars > 0 && (
          <>
            <span className="mx-2 text-border shrink-0">|</span>
            <span className="text-brand whitespace-nowrap shrink-0">选中 {selectionChars.toLocaleString()} 字</span>
          </>
        )}
        {typingSpeed > 0 && (
          <>
            <span className="mx-2 text-border shrink-0">|</span>
            <span className="whitespace-nowrap shrink-0" title="最近 60 秒的输入速度">{typingSpeed} 字/分</span>
          </>
        )}
        <span className="mx-2 text-border shrink-0">|</span>
        <span className="whitespace-nowrap shrink-0">{renderSaveLabel(saveState)}</span>
        {/* 专注模式也保留续写条：与字数、我卡住了同占一行（不把 overflow 放外层，避免裁切上浮状态条） */}
        {statusSlot && (
          <div className="ml-3 flex-1 min-w-0">
            {statusSlot}
          </div>
        )}

        <div className="ml-auto pl-2 flex items-center gap-2 shrink-0">
          {(
            <button
              onClick={() => setStuckOpen((v) => !v)}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12px] font-medium shadow-sm transition-colors whitespace-nowrap shrink-0 ${
                stuckOpen
                  ? "bg-brand-strong text-white"
                  : "bg-brand text-white hover:bg-brand-strong"
              }`}
            >
              <IconStuck width={14} height={14} />
              我卡住了
            </button>
          )}
        </div>
      </div>

      <StuckPanel
        open={stuckOpen}
        onClose={() => setStuckOpen(false)}
        workId={workId}
        chapterId={chapter?.id}
        onRunTask={(t) => {
          if (!DISPATCHABLE_TYPES.has(t)) {
            notify(`AI 建议里的动作「${t}」不被支持，已忽略`);
            return;
          }
          setStuckOpen(false);
          runTask(t);
        }}
      />

      {/* §19.5 inspire 候选弹层 */}
      {popover &&
        (popover.items.length > 0 ? (
          <InspireCandidatesPopover
            kind={popover.kind}
            items={popover.items as never}
            onInsert={insertAtCursor}
            onClose={() => setPopover(null)}
            workId={workId}
          />
        ) : running ? (
          <div className="fixed top-24 left-1/2 -translate-x-1/2 z-50 w-[min(620px,calc(100vw-32px))] bg-panel border border-border rounded-2xl shadow-2xl">
            <div className="flex items-center gap-2 px-5 py-3 border-b border-border-soft text-[13px]">
              <span className="w-2 h-2 rounded-full bg-brand animate-pulse" />
              正在生成候选…
              <button
                onClick={() => {
                  ai.cancel();
                  setPopover(null);
                }}
                className="ml-auto text-[12px] text-text-mute hover:text-danger underline"
              >
                取消
              </button>
            </div>
            <div className="px-3 py-3 space-y-2">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-[68px] rounded-lg border border-border-soft bg-bg/60 animate-pulse"
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="fixed top-24 left-1/2 -translate-x-1/2 z-50 px-5 py-4 bg-panel border border-border rounded-xl shadow-2xl text-[13px]">
            <span className="inline-flex items-center gap-3">
              AI 这次没有给出候选，可以换个提示词再试
              <button
                onClick={() => setPopover(null)}
                className="text-text-mute hover:text-text underline text-[12px]"
              >
                关闭
              </button>
            </span>
          </div>
        ))}
    </div>
  );
}

function renderSaveLabel(s?: SaveState) {
  if (!s || s.kind === "idle")
    return (
      <span className="flex items-center gap-1">
        <span className="text-success">自动保存已开启</span>
      </span>
    );
  if (s.kind === "dirty")
    return (
      <span className="flex items-center gap-1">
        <span className="text-text-mute">输入中…</span>
      </span>
    );
  if (s.kind === "saving")
    return (
      <span className="flex items-center gap-1">
        <span className="text-brand">保存中…</span>
      </span>
    );
  if (s.kind === "saved")
    return (
      <span className="flex items-center gap-1">
        <span className="text-success">已保存</span>
      </span>
    );
  if (s.kind === "conflict")
    return (
      <span className="flex items-center gap-1">
        <span className="text-warn">需要解决冲突</span>
      </span>
    );
  return (
    <span className="flex items-center gap-1">
      自动保存：<span className="text-danger">{s.message}</span>
    </span>
  );
}

function IconBookmarkSmall() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <path d="M19 21 12 16l-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z" />
    </svg>
  );
}

function IconRhythm() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <path d="M3 12h3l3-7 4 14 3-7h5" />
    </svg>
  );
}

function IconStarSmall() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2.5 14.9 9l6.6.6-5 4.4 1.6 6.5-6.1-3.7-6.1 3.7L7.5 14l-5-4.4 6.6-.6Z" />
    </svg>
  );
}

function IconBrushSmall() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <path d="M9 18a3 3 0 1 1-3-3c1.5 0 3-1.5 3-3 0-2 2-3 4-3 3 0 6 2 6 5 0 2-2 4-4 4-2 0-3 1-3 3" />
    </svg>
  );
}

// ---- 章节状态徽章(标题旁的下拉切换) ----
type StatusKey = "draft" | "writing" | "done";

const STATUS_OPTIONS: Array<{
  key: StatusKey;
  label: string;
  desc: string;
  dot: string;
  pill: string;
  text: string;
}> = [
  {
    key: "draft",
    label: "草稿",
    desc: "想法草拟中",
    dot: "bg-text-mute",
    pill: "bg-bg text-text-mute border border-border",
    text: "text-text-mute",
  },
  {
    key: "writing",
    label: "写作中",
    desc: "正在推进的章节",
    dot: "bg-brand",
    pill: "bg-brand-soft text-brand border border-brand/30",
    text: "text-brand",
  },
  {
    key: "done",
    label: "已完成",
    desc: "本章已封稿",
    dot: "bg-success",
    pill: "bg-success/10 text-success border border-success/30",
    text: "text-success",
  },
];

function statusOptionOf(s: ChapterStatus): (typeof STATUS_OPTIONS)[number] {
  // 后端的 planned 在 UI 层归到 draft 显示
  const key: StatusKey = s === "writing" || s === "done" ? s : "draft";
  return STATUS_OPTIONS.find((o) => o.key === key) ?? STATUS_OPTIONS[0];
}

/**
 * 摘要新鲜度按钮（标题栏）：
 * - none  → 「生成摘要」        点击 = 生成
 * - stale → 「摘要需更新」(黄)   正文改过；点击 = 重新生成
 * - fresh → 「摘要 ✓」(绿)      与正文同步；点击 = 强制重跑
 * - manual→ 「摘要·手动」        用户手改过；点击 = 让 AI 重写（覆盖手改）
 * 状态由后端按 summaryHash vs contentHash 计算，自动保存刷新 detail 时自然更新。
 */
function SummaryBadge({
  chapter,
  wordCount,
  onRefresh,
}: {
  chapter: ChapterDetail;
  /** 编辑器实时字数（正文太短时禁用生成，双保险：后端同样校验） */
  wordCount: number;
  onRefresh?: () => Promise<void>;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  // 切章：断开 SSE、清状态
  useEffect(() => {
    setRunning(false);
    setError(null);
    return () => {
      esRef.current?.close();
      esRef.current = null;
    };
  }, [chapter.id]);

  const tooShort = wordCount < 30;

  const run = async () => {
    if (running || tooShort) return;
    setRunning(true);
    setError(null);
    try {
      const { taskId } = await apiChapters.summarize(chapter.id);
      // SSE 精确等待终态：端点会 replay 历史事件，任务已完成也能立即收到
      await new Promise<void>((resolve, reject) => {
        const es = new EventSource(ssePathForTask(taskId), {
          withCredentials: false,
        });
        esRef.current = es;
        const timeout = setTimeout(() => {
          es.close();
          reject(new Error("生成超时"));
        }, 90_000);
        const done = (fn: () => void) => {
          clearTimeout(timeout);
          es.close();
          esRef.current = null;
          fn();
        };
        es.addEventListener("task_succeeded", () => done(resolve));
        es.addEventListener("task_failed", () =>
          done(() => reject(new Error("生成失败"))),
        );
        es.addEventListener("task_cancelled", () =>
          done(() => reject(new Error("任务被取消"))),
        );
        // 网络闪断由 EventSource 自动重连 + Last-Event-ID replay 兜底
      });
      // 精确更新：只合并摘要字段，不动 contentJson（不打断输入）
      await onRefresh?.();
    } catch (e) {
      setError(formatApiError(e, { fallback: "生成失败" }));
    } finally {
      setRunning(false);
    }
  };

  const st = chapter.summaryState;
  const view = running
    ? {
        label: "摘要生成中…",
        cls: "bg-brand-soft text-brand border-brand/30 animate-pulse",
        tip: "AI 正在阅读本章正文",
      }
    : error
      ? {
          label: "生成失败，重试",
          cls: "bg-danger/10 text-danger border-danger/30",
          tip: `${error}。点击重试。`,
        }
      : tooShort
        ? {
            label: "正文太短",
            cls: "bg-bg text-text-mute border-border opacity-60 cursor-not-allowed",
            tip: "正文不足 30 字，无需生成摘要",
          }
        : st === "none"
        ? {
            label: "生成摘要",
            cls: "bg-bg text-text-soft border-border hover:border-brand hover:text-brand",
            tip: "让 AI 为本章生成 60-100 字摘要（供上下文与体检使用）",
          }
        : st === "stale"
          ? {
              label: "摘要需更新",
              cls: "bg-warn/10 text-warn border-warn/40 hover:border-warn",
              tip: `正文已修改，摘要还是旧版。点击重新生成。\n当前摘要：${chapter.summary ?? ""}`,
            }
          : st === "manual"
            ? {
                label: "摘要·手动",
                cls: "bg-bg text-text-soft border-border hover:border-brand hover:text-brand",
                tip: `你手动编辑过摘要，AI 不会自动覆盖。点击 = 让 AI 重写。\n当前摘要：${chapter.summary ?? ""}`,
              }
            : {
                label: "摘要 ✓",
                cls: "bg-success/10 text-success border-success/30 hover:border-success",
                tip: `摘要与正文同步。点击可强制重新生成。\n当前摘要：${chapter.summary ?? ""}`,
              };

  return (
    <button
      onClick={() => void run()}
      disabled={running || tooShort}
      title={view.tip}
      className={`shrink-0 h-7 px-2.5 rounded-full border text-[12px] font-medium transition-colors whitespace-nowrap ${view.cls}`}
    >
      {view.label}
    </button>
  );
}

function ChapterStatusBadge({
  status,
  onChange,
}: {
  status: ChapterStatus;
  onChange: (next: ChapterStatus) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current) return;
      if (!wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = statusOptionOf(status);

  const pick = async (next: StatusKey) => {
    if (next === current.key) {
      setOpen(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onChange(next);
      setOpen(false);
    } catch (e) {
      setError(formatApiError(e, { fallback: "状态保存失败" }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={saving}
        title="切换章节状态"
        className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[12px] font-medium transition-opacity ${current.pill} ${saving ? "opacity-60" : "hover:opacity-90"}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full ${current.dot}`} />
        <span>{current.label}</span>
        <IconChevronDown width={12} height={12} className="opacity-70" />
      </button>
      {open && (
        <div className="absolute right-0 top-9 z-30 w-44 bg-panel border border-border rounded-lg shadow-lg py-1 text-[12.5px]">
          {STATUS_OPTIONS.map((opt) => {
            const active = opt.key === current.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => void pick(opt.key)}
                disabled={saving}
                className={`w-full flex items-start gap-2 px-3 py-2 text-left hover:bg-bg disabled:opacity-60 ${active ? "bg-bg/60" : ""}`}
              >
                <span
                  className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${opt.dot}`}
                />
                <div className="flex-1 min-w-0">
                  <div
                    className={`font-medium ${active ? opt.text : "text-text"}`}
                  >
                    {opt.label}
                  </div>
                  <div className="text-[11px] text-text-mute">{opt.desc}</div>
                </div>
                {active && (
                  <span className="text-[11px] text-text-mute shrink-0">
                    当前
                  </span>
                )}
              </button>
            );
          })}
          {error && (
            <div className="px-3 py-1.5 text-[11px] text-danger border-t border-border">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

