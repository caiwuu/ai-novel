"use client";

import { setLiveWordCountMode } from "@/lib/pm-plaintext";
import { useShortcut } from "@/lib/shortcuts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { Editor as TiptapEditor } from "@tiptap/react";
import { Sidebar } from "@/components/Sidebar";
import { Editor } from "@/components/Editor";
import { RightPanel } from "@/components/RightPanel";
import { AIContinueBar } from "@/components/AIContinueBar";
import {
  api,
  ApiError,
  apiChapters,
  apiRevisions,
  apiScenes,
  apiSettings,
  apiVolumes,
  apiWorks,
  type ChapterDetail,
  type ChapterStatus,
  type ChapterSummary,
  type ProseMirrorDoc,
  type SceneSplitProposal,
  type SceneSummary,
  type VolumeSummary,
  type WorkSummary,
} from "@/lib/api";
import {
  DeleteVolumeDialog,
  VolumeFormDialog,
} from "@/components/VolumeDialogs";
import { RevisionsDialog } from "@/components/RevisionsDialog";
import { formatApiError } from "@/lib/format-error";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { leadSceneIdOf, sceneHasInfo } from "@/components/SceneList";
import { useUnsavedGuard } from "@/lib/hooks/useUnsavedGuard";
import {
  clearLocalDraft,
  pendingLocalDraft,
  saveLocalDraft,
  type LocalDraft,
} from "@/lib/local-draft";
import { notifyUsageChanged } from "@/lib/hooks/useTodayStats";

/**
 * 锚点匹配前的归一化：模型抄原文时常把全角标点写成半角、或多带一个空格。
 * 只留中日韩汉字和字母数字，标点差异一律不计。
 *
 * 同时返回归一化串每个字符在原串里的下标，这样匹配到位置后能换算回原文偏移
 * ——不换算就只能整段插分隔符，锚点落在段中间时会把前半段错划给上一场。
 */
function normalizeAnchor(s: string): { norm: string; rawIndex: number[] } {
  const keep = /[\p{Script=Han}\p{L}\p{N}]/u;
  let norm = "";
  const rawIndex: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (keep.test(s[i])) {
      norm += s[i];
      rawIndex.push(i);
    }
  }
  return { norm, rawIndex };
}

/**
 * (work)/write 的客户端外壳。
 * - 从 ?work=xxx 取作品 id（缺省时跳 /works）
 * - 一次性拉作品 + 章节列表 + 当前章节详情
 * - 把"自动保存（含乐观锁冲突）"逻辑全部封在这里
 */
export function WriteShell() {
  const router = useRouter();
  const search = useSearchParams();
  const workId = search.get("work");
  const queryChapter = search.get("chapter");

  const [work, setWork] = useState<WorkSummary | null>(null);
  const [volumes, setVolumes] = useState<VolumeSummary[]>([]);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  // 带上 workId：切到另一个作品时，上一次的失败不该继续糊在新作品的加载界面上
  const [loadError, setLoadError] = useState<{
    workId: string;
    text: string;
  } | null>(null);
  const [workReloadTick, setWorkReloadTick] = useState(0);
  const [creatingVolume, setCreatingVolume] = useState(false);
  const [editingVolumeId, setEditingVolumeId] = useState<string | null>(null);
  const [pendingDeleteVolumeId, setPendingDeleteVolumeId] = useState<
    string | null
  >(null);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [activeDetail, setActiveDetail] = useState<ChapterDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<DetailError | null>(null);
  const [detailReloadTick, setDetailReloadTick] = useState(0);
  const [creatingChapter, setCreatingChapter] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  // 打开章节时发现比服务器新的本地草稿（上次没存上），等作者决定恢复还是丢弃
  const [draftOffer, setDraftOffer] = useState<(LocalDraft & { chapterId: string }) | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [tiptap, setTiptap] = useState<TiptapEditor | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  // 冲突「放弃本地」时 +1，强制 ChapterEditor 以远端内容重置
  const [docEpoch, setDocEpoch] = useState(0);
  // 摘要生成完成时 +1，右栏上下文 Tab 立即静默同步（替代已删除的手动刷新按钮）
  const [contextEpoch, setContextEpoch] = useState(0);

  // ---- 1) 没有 workId：跳列表
  useEffect(() => {
    if (!workId) router.replace("/works");
  }, [workId, router]);

  // 专注模式：从 localStorage 恢复 + 快捷键（默认 ⌘. / Ctrl+.，可在设置里改）切换
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (window.localStorage.getItem("ai-novel:write-focus-mode") === "1") {
        setFocusMode(true);
      }
    } catch {
      // ignore
    }
  }, []);
  useShortcut("focusMode", () => {
    setFocusMode((v) => {
      const next = !v;
      try {
        window.localStorage.setItem("ai-novel:write-focus-mode", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  });

  const toggleFocusMode = useCallback(() => {
    setFocusMode((v) => {
      const next = !v;
      try {
        window.localStorage.setItem(
          "ai-novel:write-focus-mode",
          next ? "1" : "0",
        );
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // focusMode 同步到 body class，让外层 layout 的 TopBar 能用 CSS 隐藏
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (focusMode) {
      document.body.classList.add("focus-mode");
    } else {
      document.body.classList.remove("focus-mode");
    }
    return () => {
      document.body.classList.remove("focus-mode");
    };
  }, [focusMode]);

  // ---- 1.5) URL ↔ 当前章 的双向同步
  // 首次挑章用；?chapter= 后续的变化走下面与侧栏同一条切章路径（先 flush 再切）
  const queryChapterRef = useRef(queryChapter);
  const lastQueryChapterRef = useRef(queryChapter);
  const searchStringRef = useRef("");
  useEffect(() => {
    queryChapterRef.current = queryChapter;
    searchStringRef.current = search.toString();
  }, [queryChapter, search]);

  /**
   * 把当前章写回 URL。TopBar 的「仅当前章 / 当前卷」导出、刷新、分享链接全都只认
   * ?chapter=，不回写就会作用在错的章上。
   *
   * 不会与下面"?chapter= 变化 → 切章"的 effect 形成循环：那个 effect 的第一道闸门是
   * 「URL 里的值跟上次看到的比，真的变了吗」。router.replace 走 transition，
   * setActiveChapterId 先落地、URL 后落地，中间那次 render 里 queryChapter 还是旧值——
   * 闸门此时判定"没变"直接返回，不会拿旧值把用户刚打开的章又切回去。
   * 等 URL 追上后，`queryChapter === activeChapterId` 又拦一道。
   * 所以这里**绝不能**去改 lastQueryChapterRef，那等于把第一道闸门拆了。
   */
  const syncChapterParam = useCallback(
    (chapterId: string | null) => {
      if (!workId) return;
      if ((queryChapterRef.current ?? null) === chapterId) return;
      // 就地推进：router.replace 引起的 re-render 晚于本次事件，
      // 同一个 tick 里再切一次章会读到过期值、白发一次 replace
      queryChapterRef.current = chapterId;
      const params = new URLSearchParams(searchStringRef.current);
      if (chapterId) params.set("chapter", chapterId);
      else params.delete("chapter");
      searchStringRef.current = params.toString();
      router.replace(`/write?${searchStringRef.current}`, { scroll: false });
    },
    [workId, router],
  );

  // ---- 2) 拉 work + chapters（只在换作品时全量拉）
  useEffect(() => {
    if (!workId) return;
    let alive = true;
    Promise.all([
      apiWorks.detail(workId),
      apiChapters.listByWork(workId),
      apiVolumes.listByWork(workId),
    ])
      .then(([w, list, vols]) => {
        if (!alive) return;
        setWork(w);
        setVolumes(vols);
        setChapters(list.chapters);
        const fallback = pickInitialChapter(
          list.chapters,
          queryChapterRef.current,
        );
        setActiveChapterId(fallback);
        // 从工作台 / 作品列表进来的链接不带 ?chapter=，不回写的话
        // TopBar 的「仅当前章」导出会一直是灰的
        if (fallback) syncChapterParam(fallback);
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && e.code === "WORK_NOT_FOUND") {
          router.replace("/works");
          return;
        }
        // 其余错误（断网 / 500 / 无权限）必须落到可见的失败态，
        // 否则页面会永久停在"正在加载作品…"
        setLoadError({
          workId,
          text: formatApiError(e, { fallback: "作品加载失败" }),
        });
      });
    return () => {
      alive = false;
    };
  }, [workId, workReloadTick, router, syncChapterParam]);

  // ---- 3) active 变化 → 拉详情
  useEffect(() => {
    if (!activeChapterId) {
      setActiveDetail(null);
      setDetailError(null);
      return;
    }
    let alive = true;
    setLoadingDetail(true);
    setDetailError(null);
    // 详情到达前先清空：留着上一章的话，左栏高亮的是 B、编辑器显示的却是 A
    setActiveDetail(null);
    const requested = activeChapterId;
    apiChapters
      .detail(requested)
      .then((d) => {
        if (!alive) return;
        setActiveDetail(d);
        const local = pendingLocalDraft(d.id, d.contentJson, d.updatedAt);
        setDraftOffer(local ? { ...local, chapterId: d.id } : null);
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && e.code === "CHAPTER_NOT_FOUND") {
          // 章没了就从左栏剔掉，别让用户对着一个点不开的条目反复点
          setChapters((rows) => rows.filter((r) => r.id !== requested));
          setDetailError({
            text: "这一章已经不在了（可能在别的标签页里删掉了），请从左栏另选一章。",
            retryable: false,
          });
          return;
        }
        setDetailError({
          text: formatApiError(e, { fallback: "章节内容加载失败" }),
          retryable: true,
        });
      })
      .finally(() => {
        if (alive) setLoadingDetail(false);
      });
    return () => {
      alive = false;
    };
  }, [activeChapterId, detailReloadTick]);

  // ---- 3.5) ?find=原文：从「改动影响」跳回来时滚到那一段并高亮几秒
  const queryFind = search.get("find");
  useEffect(() => {
    if (!queryFind || !tiptap || !activeDetail) return;
    if (queryChapter && activeDetail.id !== queryChapter) return;
    let clear: ReturnType<typeof setTimeout> | undefined;
    // 等编辑器换好内容、恢复完上次的滚动位置再跳，否则会被拉回去
    const run = () => {
      if (tiptap.isDestroyed) return;
      tiptap.commands.setSearchQuery(queryFind);
      if (!tiptap.commands.searchNext()) {
        setNotice({ kind: "info", text: "这一段的原文已经改过，没能定位到，请在本章里查找。" });
      } else {
        // 编辑器没有焦点时，ProseMirror 自带的滚动不生效，直接滚 DOM
        const { node } = tiptap.view.domAtPos(tiptap.state.selection.from);
        (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: "center" });
      }
      clear = setTimeout(() => {
        if (!tiptap.isDestroyed) tiptap.commands.setSearchQuery("");
      }, 5000);
    };
    // 恢复滚动也走 rAF：排在它后面，页面在后台时也不会被拉回顶部
    let frame = 0;
    const jump = setTimeout(() => {
      frame = requestAnimationFrame(run);
    }, 400);
    return () => {
      clearTimeout(jump);
      cancelAnimationFrame(frame);
      clearTimeout(clear);
      if (!tiptap.isDestroyed) tiptap.commands.setSearchQuery("");
    };
    // 只在打开这一章时跳一次；自动保存会换 detail 引用，不能因此反复把光标拉走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryFind, tiptap, activeDetail?.id, queryChapter]);

  // info 类提示是"操作已完成"的确认，看过就该消失；error 留给用户自己关
  useEffect(() => {
    if (!notice || notice.kind !== "info") return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // ---- 4) 自动保存：停笔 N 秒后写（N 来自用户设置，默认 2 秒）
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 放 ref 而不是 state：scheduleSave 每次输入都跑，让它依赖一个会变的 state
  // 会导致 handleDocChange 连锁重建，进而重置编辑器的回调引用
  const autoSaveMsRef = useRef(2000);
  useEffect(() => {
    let alive = true;
    void apiSettings
      .get()
      .then((s) => {
        if (alive) setLiveWordCountMode(s.wordCountMode);
        if (alive && s.autoSaveInterval > 0) {
          autoSaveMsRef.current = s.autoSaveInterval * 1000;
        }
      })
      .catch(() => {
        // 拿不到设置就用默认值，不值得为此打扰用户
      });
    return () => {
      alive = false;
    };
  }, []);
  // 真实输入时长：在 handleDocChange 里按"两次输入的间隔"累加，
  // 用墙钟（距上次保存）会把发呆时间也算成写作时长
  const accumActiveSec = useRef(0);
  const lastEditAtRef = useRef<number | null>(null);
  // 用 ref 同步最新的 detail / 章节列表：删章、建章都要 await 网络，
  // 期间自动保存可能已经更新过列表，闭包里的那份就过期了
  const detailRef = useRef<ChapterDetail | null>(null);
  const chaptersRef = useRef<ChapterSummary[]>(chapters);
  useEffect(() => {
    chaptersRef.current = chapters;
  }, [chapters]);
  const inflightRef = useRef(false);
  // 待保存的最新正文 + 它属于哪一章：只存 doc 的话，切章后晚到的定时器
  // 会拿 A 章的正文按 B 章的 version 发 PATCH，把 B 整份覆盖掉
  const pendingDocRef = useRef<PendingDoc | null>(null);
  // 当前那次写（含它的续传链）的 promise，切章前要能等它落地
  const savingPromiseRef = useRef<Promise<boolean> | null>(null);
  useEffect(() => {
    detailRef.current = activeDetail;
  }, [activeDetail]);

  const flushSave = useCallback(
    async (
      initial: PendingDoc,
      opts?: { keepalive?: boolean },
    ): Promise<boolean> => {
      let pending = initial;
      // 循环 = 续传链：保存期间又有新输入就接着写下一轮，
      // 于是调用方 await 到的是"全部落库"，切章不会把最后一段留在半路。
      for (;;) {
        const current = detailRef.current;
        if (!current) return false;
        // 写入令牌校验：这份正文属于哪一章，就只能写进哪一章
        if (pending.chapterId !== current.id) {
          setSaveState({
            kind: "error",
            message: "章节已切换，上一章最后的改动未能保存",
          });
          return false;
        }
        if (inflightRef.current) {
          // 正在写：记账给飞行中那轮的续传链，不能当成"已处理"丢掉
          pendingDocRef.current = pending;
          return false;
        }
        inflightRef.current = true;
        const activeSeconds = Math.min(300, Math.round(accumActiveSec.current));
        accumActiveSec.current = 0;
        setSaveState({ kind: "saving" });
        let saved = false;
        try {
          const body = {
            version: current.version,
            contentJson: pending.doc,
            activeSeconds,
          };
          // keepalive 能让请求在页面销毁后继续送达，但 body 有 64KB 硬上限，
          // 而一章正文的 ProseMirror JSON 动辄上兆——超限时 fetch 直接抛错，
          // 等于什么都没发出去。所以超限就退回普通请求：切后台时页面还活着，
          // 它照样能跑完；真的在关页面则由 useUnsavedGuard 的确认框留住用户。
          const keepalive =
            opts?.keepalive === true &&
            jsonByteLength(body) <= KEEPALIVE_MAX_BYTES;
          const updated = await api.patch<ChapterSummary>(
            `/chapters/${current.id}`,
            body,
            keepalive ? { keepalive: true } : undefined,
          );
          const nextDetail: ChapterDetail = {
            ...current,
            version: updated.version,
            wordCount: updated.wordCount,
            updatedAt: updated.updatedAt,
            contentJson: pending.doc,
            // 正文改动会让摘要过期，PATCH 响应带回最新新鲜度（标题栏按钮据此变黄）
            summaryState: updated.summaryState ?? current.summaryState,
          };
          detailRef.current = nextDetail;
          setActiveDetail(nextDetail);
          setChapters((rows) =>
            rows.map((r) =>
              r.id === updated.id
                ? {
                    ...r,
                    wordCount: updated.wordCount,
                    version: updated.version,
                    updatedAt: updated.updatedAt,
                  }
                : r,
            ),
          );
          setSaveState({ kind: "saved", at: Date.now() });
          setNotice((n) => (n?.retry ? null : n));
          // 没有更新的改动在排队 = 本地草稿里那份已经落库，可以清掉
          const queued = pendingDocRef.current;
          if (!queued || queued.chapterId !== current.id || queued.doc === pending.doc) {
            if (draftTimer.current) {
              clearTimeout(draftTimer.current);
              draftTimer.current = null;
            }
            clearLocalDraft(current.id);
          }
          notifyUsageChanged();
          // 切场与上下文（出场角色等）都在正文保存后变化，顺手同步右栏
          setSceneEpoch((e) => e + 1);
          setContextEpoch((e) => e + 1);
          saved = true;
        } catch (e) {
          if (e instanceof ApiError && e.code === "CHAPTER_VERSION_CONFLICT") {
            setSaveState({ kind: "conflict" });
            setConflict({
              chapterId: current.id,
              sentDoc: pending.doc,
              details: e.details ?? null,
            });
            return false;
          }
          const message = formatApiError(e, { fallback: "保存失败" });
          setSaveState({ kind: "error", message });
          // 状态栏那行小字太容易被忽略，而"保存失败"是本页最贵的一种失败
          setNotice({ kind: "error", text: `自动保存失败：${message}`, retry: true });
        } finally {
          inflightRef.current = false;
        }
        const next = pendingDocRef.current;
        if (!saved || !next || next.doc === pending.doc) {
          // 已落库的那份不再留在 pending：否则切章会重复 PATCH，
          // 更糟的是会被令牌校验误判成"未能保存"
          if (saved && next?.doc === pending.doc) pendingDocRef.current = null;
          return saved;
        }
        pendingDocRef.current = null;
        pending = next;
      }
    },
    [],
  );

  const scheduleSave = useCallback(
    (pending: PendingDoc) => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        savingPromiseRef.current = flushSave(pending);
      }, autoSaveMsRef.current);
    },
    [flushSave],
  );

  /**
   * 切章 / 改标题 / 改目标 / 改状态 / 删章前：把待保存正文彻底落库。
   * 有请求在飞时先等它连同续传链跑完——直接调 flushSave 会命中 inflight 早退，
   * 那一段还没提交的文字就被无声丢掉了。
   */
  const flushPending = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const inflight = savingPromiseRef.current;
    if (inflight) await inflight;
    const pending = pendingDocRef.current;
    if (!pending) return;
    savingPromiseRef.current = flushSave(pending);
    await savingPromiseRef.current;
  }, [flushSave]);

  // 组件卸载或切章前强行 flush（避免最后一次输入丢掉）
  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (pendingDocRef.current) void flushSave(pendingDocRef.current);
    };
  }, [flushSave]);

  // 关标签页 / 刷新 / 切后台：组件 cleanup 那条路走不到，只能靠页面级事件兜底
  const hasUnsaved = useCallback(() => {
    if (inflightRef.current) return true;
    const pending = pendingDocRef.current;
    // 写入令牌对不上的 pending 已经救不回来了，别拿它去拦用户
    return pending !== null && pending.chapterId === detailRef.current?.id;
  }, []);
  const flushOnUnload = useCallback(() => {
    const pending = pendingDocRef.current;
    if (!pending || pending.chapterId !== detailRef.current?.id) return;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    savingPromiseRef.current = flushSave(pending, { keepalive: true });
  }, [flushSave]);
  useUnsavedGuard({ hasUnsaved, onFlush: flushOnUnload });

  // ⌘S / Ctrl+S 立即保存：速查表里承诺过，而浏览器默认是"保存网页"，
  // 正好与"我刚保存了章节"的心智相反，必须拦下来。
  // 用 capture 阶段注册：TopBar 有一个"没有页面级处理时才提示无需保存"的全局兜底，
  // 它靠 defaultPrevented 让位，而它的 effect 注册得比这里早（layout 子树先于 page），
  // 冒泡阶段会抢在前面弹出与实际行为相反的提示。
  useShortcut("save", () => void flushPending(), { capture: true });

  // ---- 5) 切章节：先把待保存的 flush 掉
  const handleChapterSelect = useCallback(
    async (id: string) => {
      if (id === activeChapterId) return;
      await flushPending();
      setActiveChapterId(id);
      syncChapterParam(id);
    },
    [activeChapterId, flushPending, syncChapterParam],
  );

  // 站内跳章（右栏伏笔 chip / 大纲章卡 / ⌘K）只改 ?chapter=，组件不卸载、
  // 也不经过侧栏点击。这里把它引到同一条路径上，保证切走前先把正文写完。
  useEffect(() => {
    if (lastQueryChapterRef.current === queryChapter) return;
    lastQueryChapterRef.current = queryChapter;
    if (!queryChapter || queryChapter === activeChapterId) return;
    void handleChapterSelect(queryChapter);
  }, [queryChapter, activeChapterId, handleChapterSelect]);

  // 标题 / 目标 / 状态三个元信息 PATCH 共用一条串行队列，避免连改标题+目标撞乐观锁 409
  const metaQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueMetaUpdate = useCallback(
    <T,>(task: () => Promise<T>): Promise<T> => {
      const next = metaQueueRef.current.then(task, task);
      metaQueueRef.current = next.catch(() => undefined);
      return next;
    },
    [],
  );

  // ---- 5.4) 保存"章节标题"：先 flush 正文 pending，再单独 PATCH title
  const handleSaveTitle = useCallback(
    (title: string) =>
      enqueueMetaUpdate(async () => {
        const current = detailRef.current;
        if (!current) return;
        const trimmed = title.trim();
        if (!trimmed) throw new Error("标题不能为空");
        if (trimmed === current.title) return;
        await flushPending();
        const baseline = detailRef.current;
        if (!baseline) return;
        const updated = await apiChapters.update(baseline.id, {
          version: baseline.version,
          title: trimmed,
        });
        const nextDetail: ChapterDetail = {
          ...baseline,
          version: updated.version,
          updatedAt: updated.updatedAt,
          title: trimmed,
        };
        detailRef.current = nextDetail;
        setActiveDetail(nextDetail);
        setChapters((rows) =>
          rows.map((r) =>
            r.id === updated.id
              ? {
                  ...r,
                  version: updated.version,
                  updatedAt: updated.updatedAt,
                  title: trimmed,
                }
              : r,
          ),
        );
        setContextEpoch((e) => e + 1);
      }),
    [enqueueMetaUpdate, flushPending],
  );

  // ---- 5.5) 保存"本章目标"：先 flush 正文 pending，再单独 PATCH goal
  const handleSaveGoal = useCallback(
    (goal: string | null) =>
      enqueueMetaUpdate(async () => {
        const current = detailRef.current;
        if (!current) return;
        // 把待写正文先 flush 完，避免 version 抢冲突
        await flushPending();
        const baseline = detailRef.current;
        if (!baseline) return;
        const updated = await apiChapters.update(baseline.id, {
          version: baseline.version,
          goal,
        });
        const nextDetail: ChapterDetail = {
          ...baseline,
          version: updated.version,
          updatedAt: updated.updatedAt,
          goal,
        };
        detailRef.current = nextDetail;
        setActiveDetail(nextDetail);
        setChapters((rows) =>
          rows.map((r) =>
            r.id === updated.id
              ? { ...r, version: updated.version, updatedAt: updated.updatedAt }
              : r,
          ),
        );
        setContextEpoch((e) => e + 1);
      }),
    [enqueueMetaUpdate, flushPending],
  );

  // ---- 5.7) 保存"章节状态":先 flush 正文,再单独 PATCH status
  const handleSaveStatus = useCallback(
    (status: ChapterStatus) =>
      enqueueMetaUpdate(async () => {
        const current = detailRef.current;
        if (!current) return;
        if (current.status === status) return;
        await flushPending();
        const baseline = detailRef.current;
        if (!baseline) return;
        const justFinishing = status === "done" && baseline.status !== "done";
        const updated = await apiChapters.update(baseline.id, {
          version: baseline.version,
          status,
        });
        const nextDetail: ChapterDetail = {
          ...baseline,
          version: updated.version,
          updatedAt: updated.updatedAt,
          status,
        };
        detailRef.current = nextDetail;
        setActiveDetail(nextDetail);
        setChapters((rows) =>
          rows.map((r) =>
            r.id === updated.id
              ? {
                  ...r,
                  version: updated.version,
                  updatedAt: updated.updatedAt,
                  status,
                }
              : r,
          ),
        );
        // 刚切到 done:后端 UsageDaily.chaptersDone +1,通知 dashboard 刷新
        if (justFinishing) notifyUsageChanged();
      }),
    [enqueueMetaUpdate, flushPending],
  );

  // ---- 5.6) 删除章节(软删入回收站)
  const handleDeleteChapter = useCallback(
    async (id: string) => {
      // 删的是当前章:先把待保存内容 flush(避免 version 冲突)
      if (id === activeChapterId) {
        await flushPending();
      }
      // 不吞错误：抛出去让 Sidebar 的确认弹窗留在原地并内联说明原因，
      // 否则"弹窗关闭"会被用户当成删除成功
      await apiChapters.remove(id);
      // 相邻章在 updater 外面算：updater 必须是纯函数，在里面赋值给外部变量
      // 只有"更新队列恰好为空"时才同步生效，否则会拿到被删章自己的 id
      const list = chaptersRef.current;
      const removedIdx = list.findIndex((r) => r.id === id);
      const remaining = list.filter((r) => r.id !== id);
      setChapters((rows) => rows.filter((r) => r.id !== id));
      if (id === activeChapterId) {
        const fallback =
          remaining[removedIdx] ??
          remaining[removedIdx - 1] ??
          remaining[remaining.length - 1] ??
          null;
        setActiveChapterId(fallback?.id ?? null);
        if (!fallback) setActiveDetail(null);
        syncChapterParam(fallback?.id ?? null);
      }
    },
    [activeChapterId, flushPending, syncChapterParam],
  );

  // ---- 6) 新建章节（支持指定目标卷，如空卷直接建章）
  const handleCreateChapter = useCallback(
    async (targetVolumeId?: string) => {
      if (!workId || creatingChapter) return;
      setCreatingChapter(true);
      try {
        // 建完就切章，等于换了写入目标：先把当前章没落库的正文写完
        await flushPending();
        const anchor =
          chaptersRef.current.find((c) => c.id === activeChapterId) ?? null;
        // 显式指定了卷（例如选中了空卷或点卷菜单里的「新建章节」）就落到该卷末尾；
        // 否则跟随当前活动章所在卷并插在其后
        const payload = targetVolumeId
          ? { volumeId: targetVolumeId }
          : anchor
            ? { volumeId: anchor.volumeId, insertAfter: anchor.id }
            : {};
        const created = await apiChapters.create(workId, payload);
        setChapters((rows) => {
          if (targetVolumeId) {
            return [...rows, created];
          }
          const idx = anchor ? rows.findIndex((r) => r.id === anchor.id) : -1;
          if (idx < 0) return [...rows, created];
          return [...rows.slice(0, idx + 1), created, ...rows.slice(idx + 1)];
        });
        setActiveChapterId(created.id);
        syncChapterParam(created.id);
      } catch (e) {
        setNotice({
          kind: "error",
          text: `新建章节失败：${formatApiError(e, { fallback: "请稍后重试" })}`,
        });
      } finally {
        setCreatingChapter(false);
      }
    },
    [workId, creatingChapter, activeChapterId, flushPending, syncChapterParam],
  );

  // ---- 6.5) 卷 CRUD: 拉一遍最新数据(章节会因删卷迁动)
  const reloadVolumesAndChapters = useCallback(async () => {
    if (!workId) return;
    const [vols, list] = await Promise.all([
      apiVolumes.listByWork(workId),
      apiChapters.listByWork(workId),
    ]);
    setVolumes(vols);
    setChapters(list.chapters);
  }, [workId]);

  /** 提交成功后刷新列表；刷新失败要单独说清"操作已生效"，否则用户会重做一遍 */
  const reloadAfterMutation = useCallback(
    async (doneText: string): Promise<boolean> => {
      try {
        await reloadVolumesAndChapters();
        return true;
      } catch {
        setNotice({
          kind: "error",
          text: `${doneText}，但列表刷新失败，请刷新页面查看最新结果`,
        });
        return false;
      }
    },
    [reloadVolumesAndChapters],
  );

  const editingVolume = useMemo(
    () => volumes.find((v) => v.id === editingVolumeId) ?? null,
    [volumes, editingVolumeId],
  );
  const pendingDeleteVolume = useMemo(
    () => volumes.find((v) => v.id === pendingDeleteVolumeId) ?? null,
    [volumes, pendingDeleteVolumeId],
  );
  // 后端删卷时先找 order 更小的卷，没有才退到下一卷（volumes.service.ts）——
  // 二次确认得说清章节到底去哪，不能一律写"上一卷"
  const deleteVolumeFallback = useMemo(() => {
    if (!pendingDeleteVolume) return null;
    const sorted = [...volumes].sort((a, b) => a.order - b.order);
    const idx = sorted.findIndex((v) => v.id === pendingDeleteVolume.id);
    if (idx < 0) return null;
    return sorted[idx - 1] ?? sorted[idx + 1] ?? null;
  }, [volumes, pendingDeleteVolume]);

  // ---- 7) Editor 回调：内容变更（只调度，不立即写）
  const handleDocChange = useCallback(
    (doc: ProseMirrorDoc, chapterId?: string) => {
      // 归属以编辑器自报为准：切章后详情还没到的窗口里，编辑器显示的仍是上一章
      const owner = chapterId ?? detailRef.current?.id;
      if (!owner) return;
      const now = Date.now();
      const prevEdit = lastEditAtRef.current;
      lastEditAtRef.current = now;
      // 单次间隔封顶 30s：超过就是发呆/去泡咖啡了，不该计进 UsageDaily
      if (prevEdit != null) {
        accumActiveSec.current += Math.min(30, Math.round((now - prevEdit) / 1000));
      }
      const pending: PendingDoc = { chapterId: owner, doc };
      pendingDocRef.current = pending;
      // 本地镜像一份：断网 / 崩溃 / 关机时最后几分钟的字还在
      if (draftTimer.current) clearTimeout(draftTimer.current);
      draftTimer.current = setTimeout(() => {
        draftTimer.current = null;
        saveLocalDraft(owner, doc);
      }, 800);
      // 已经是 dirty 就别再 set 新对象：否则每敲一个字整页（侧栏 / 编辑器 / 右栏）都要重渲染
      setSaveState((s) => (s.kind === "dirty" ? s : { kind: "dirty" }));
      // 飞行中：等当前 flush 的续传链自动接手
      if (inflightRef.current) return;
      scheduleSave(pending);
    },
    [scheduleSave],
  );

  // ---- 7.5) 摘要生成完成后：只合并摘要相关字段。
  // 不能整体 setActiveDetail(fresh)：contentJson 引用变化会触发编辑器 setContent，
  // 打断正在输入的用户（丢未保存内容 + 光标跳动）。
  const handleRefreshSummary = useCallback(async () => {
    const id = detailRef.current?.id;
    if (!id) return;
    const fresh = await apiChapters.detail(id);
    const cur = detailRef.current; // await 后重读，拿保存回调可能更新过的最新本地态
    if (!cur || cur.id !== id) return; // 已切章，丢弃
    const next: ChapterDetail = {
      ...cur,
      summary: fresh.summary,
      summaryState: fresh.summaryState,
      digest: fresh.digest,
    };
    detailRef.current = next;
    setActiveDetail(next);
    setContextEpoch((e) => e + 1); // 右栏上下文立即同步新摘要
  }, []);

  // ---- 7.4) 场景
  // 光标在第几场，由编辑器按文档实时算出来（服务端的 context 接口不带光标位置，
  // 只能默认取章末，会让高亮永远钉在最后一场）
  const [currentSceneId, setCurrentSceneId] = useState<string | null>(null);
  // 正文里 sceneBreak 增删后右栏列表要跟上；保存成功时 +1（切场是后端在保存时算的）
  const [sceneEpoch, setSceneEpoch] = useState(0);
  // 第 1 场标头：多场或第 1 场有标题时在正文顶部展示同款 an-scene-break，避免视觉上像第 1 场漏插
  const [firstSceneTitle, setFirstSceneTitle] = useState<string | null>(null);
  const [firstScene, setFirstScene] = useState<SceneSummary | null>(null);
  // 等作者确认删除的场景
  const [deletingScene, setDeletingScene] = useState<SceneSummary | null>(null);

  // 切章后先清空：旧章第 1 场的删除按钮不能留在新章上
  useEffect(() => {
    setFirstScene(null);
    setDeletingScene(null);
  }, [activeChapterId]);

  useEffect(() => {
    if (!activeChapterId) {
      setFirstSceneTitle(null);
      return;
    }
    let alive = true;
    apiScenes
      .listByChapter(activeChapterId)
      .then((list) => {
        if (!alive) return;
        const first = list[0];
        setFirstScene(first ?? null);
        if (list.length > 1 || first?.title) {
          setFirstSceneTitle(first?.title?.trim() || "第 1 场");
        } else {
          setFirstSceneTitle(null);
        }
      })
      .catch(() => {
        if (alive) setFirstSceneTitle(null);
      });
    return () => {
      alive = false;
    };
  }, [activeChapterId, sceneEpoch]);

  /**
   * 跳到正文里的某一场。
   * sceneBreak 是文档里的真实节点，遍历找到 attrs.sceneId 匹配的那个即可；
   * 前导场（章内第一个分隔符之前的内容）没有节点，滚到文首。
   */
  const jumpToScene = useCallback(
    (sceneId: string) => {
      const ed = tiptap;
      if (!ed) return;
      let pos: number | null = null;
      ed.state.doc.descendants((node, p) => {
        if (pos != null) return false;
        if (node.type.name === "sceneBreak" && node.attrs?.sceneId === sceneId) {
          pos = p;
          return false;
        }
        return true;
      });
      // 前导场：滚到正文最开头
      const target = pos ?? 0;
      ed.chain()
        .focus()
        .setTextSelection(Math.min(target + 1, ed.state.doc.content.size))
        .scrollIntoView()
        .run();
    },
    [tiptap],
  );

  /**
   * 删除一场（正文一个字都不删）。
   * - 后面的场：删掉正文里的分隔符，内容并入上一场，场景信息随保存一起消失。
   * - 第 1 场：它没有分隔符，标题 / 地点 / 目标单独存着，删正文删不到，只能清空这些信息。
   */
  const deleteScene = useCallback(
    async (scene: SceneSummary) => {
      setDeletingScene(null);
      try {
        if (scene.id === leadSceneIdOf(scene.chapterId)) {
          await apiScenes.update(scene.id, {
            title: null,
            location: null,
            storyTime: null,
            povCharacterId: null,
            goal: null,
            outcome: null,
          });
        } else {
          const ed = tiptap;
          if (!ed || detailRef.current?.id !== scene.chapterId) return;
          let range: { from: number; to: number } | null = null;
          ed.state.doc.descendants((node, pos) => {
            if (node.type.name === "sceneBreak" && node.attrs?.sceneId === scene.id) {
              range = { from: pos, to: pos + node.nodeSize };
            }
            return range === null;
          });
          if (range) {
            ed.commands.deleteRange(range);
            pendingDocRef.current = {
              chapterId: scene.chapterId,
              doc: ed.getJSON() as ProseMirrorDoc,
            };
          }
          await flushPending();
          // 后端在保存之后异步切场，等这一场真的没了再刷新列表
          for (let i = 0; i < 10; i++) {
            const list = await apiScenes.listByChapter(scene.chapterId);
            if (!list.some((s) => s.id === scene.id)) break;
            await new Promise((r) => setTimeout(r, 300));
          }
        }
        setSceneEpoch((n) => n + 1);
        setContextEpoch((n) => n + 1);
      } catch (e) {
        setNotice({ kind: "error", text: formatApiError(e, { fallback: "场景没有删掉，请重试" }) });
      }
    },
    [tiptap, flushPending],
  );

  /**
   * 应用 AI 给的分场建议。
   *
   * 模型只能给锚点句（这一场第一段的开头原文），位置得在前端算：
   * 找到含锚点的那一段，在锚点处插一个 sceneBreak。锚点落在段落中间时先把
   * 段落切开——模型经常在一个自然段里换场，整段插会把前半段错划给上一场。
   *
   * 倒序插入：从后往前插，前面段落的位置不会被已插入的节点顶偏。
   *
   * 插完保存一次让后端切场建 Scene 行，再按顺序把地点 / 时间 / 目标写回去。
   * 只在"本章还没分过场"时提供入口，所以插入后场序与建议序一一对应。
   */
  const applySceneSplits = useCallback(
    async (splits: SceneSplitProposal[]) => {
      const ed = tiptap;
      const chapterId = detailRef.current?.id;
      if (!ed || !chapterId) return { inserted: 0, missed: splits.length };

      // 1) 锚点 → 文档位置（先精确匹配，未命中时退化用前 6-8 字前缀匹配，容忍模型偶发改写尾字）
      type Hit = { docPos: number; needSplit: boolean; split: SceneSplitProposal };
      const hits: Hit[] = [];
      const seen = new Set<number>();
      const findInDoc = (needle: string): { docPos: number; needSplit: boolean } | null => {
        if (!needle) return null;
        let found: { docPos: number; needSplit: boolean } | null = null;
        ed.state.doc.forEach((node, offset) => {
          if (found || !node.isTextblock) return;
          const { norm, rawIndex } = normalizeAnchor(node.textContent);
          const at = norm.indexOf(needle);
          if (at < 0) return;
          const rawOffset = rawIndex[at] ?? 0;
          found = {
            // offset 是段落节点本身的位置，+1 进入它的内容
            docPos: rawOffset === 0 ? offset : offset + 1 + rawOffset,
            needSplit: rawOffset > 0,
          };
        });
        return found;
      };
      // 第一条建议是章首那一场，本来就不需要分隔符
      for (const split of splits.slice(1)) {
        const { norm: anchor } = normalizeAnchor(split.anchorText);
        if (!anchor) continue;
        const matched =
          findInDoc(anchor) ??
          (anchor.length > 8 ? findInDoc(anchor.slice(0, 8)) : null) ??
          (anchor.length > 6 ? findInDoc(anchor.slice(0, 6)) : null);
        if (matched && !seen.has(matched.docPos)) {
          seen.add(matched.docPos);
          hits.push({ ...matched, split });
        }
      }
      hits.sort((a, b) => a.docPos - b.docPos);

      // 一处都没命中：直接返回，不要静默覆盖第 1 场元信息
      if (hits.length === 0) {
        return { inserted: 0, missed: splits.length - 1 };
      }

      // 2) 倒序插入
      const tr = ed.state.tr;
      const breakType = ed.schema.nodes.sceneBreak;
      if (!breakType) return { inserted: 0, missed: splits.length - 1 };
      const firstInsertedPos = hits[0].docPos;
      for (let i = hits.length - 1; i >= 0; i--) {
        const h = hits[i];
        const node = breakType.create({
          sceneId: `sc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
          title: h.split.title || null,
        });
        if (h.needSplit) {
          // split 之后前半段的闭合标记占一位，两段之间的空隙就是 docPos + 1
          tr.split(h.docPos);
          tr.insert(h.docPos + 1, node);
        } else {
          tr.insert(h.docPos, node);
        }
      }
      ed.view.dispatch(tr);
      // 滚到第一个新插入的分隔符，让作者立刻看到插入生效
      ed.chain()
        .setTextSelection(Math.min(firstInsertedPos + 1, ed.state.doc.content.size))
        .scrollIntoView()
        .run();

      // 显式写入 pendingDocRef，确保 flushPending 一定把带 sceneBreak 的文档落盘
      pendingDocRef.current = {
        chapterId,
        doc: ed.getJSON() as ProseMirrorDoc,
      };
      // 3) 落盘，让后端切场
      await flushPending();

      // 4) 元信息写回。落在文档里的建议（含章首那条）与新场次同序
      const applied = [splits[0], ...hits.map((h) => h.split)];
      try {
        // 后端切场是保存后异步做的，保存响应回来时 Scene 行往往还没建出来。
        // 直接读会拿到切场前那一条，把所有元信息糊到第一场上。
        let scenes = await apiScenes.listByChapter(chapterId);
        for (let i = 0; i < 10 && scenes.length < applied.length; i++) {
          await new Promise((r) => setTimeout(r, 300));
          scenes = await apiScenes.listByChapter(chapterId);
        }
        await Promise.all(
          scenes.slice(0, applied.length).map((scene, i) => {
            const p = applied[i];
            if (!p) return Promise.resolve();
            return apiScenes.update(scene.id, {
              title: p.title || null,
              location: p.location || null,
              storyTime: p.storyTime || null,
              goal: p.goal || null,
            });
          }),
        );
      } catch {
        // 元信息写失败不影响分场本身，作者可以手动补
      }
      setSceneEpoch((n) => n + 1);
      return { inserted: hits.length, missed: splits.length - 1 - hits.length };
    },
    [tiptap, flushPending],
  );

  // ---- 7.5) 版本快照
  const [revisionsOpen, setRevisionsOpen] = useState(false);

  /**
   * 替换类 AI 任务发起前存档。
   * 必须先 flushPending：快照存的是服务端当前正文，不落盘的话最近几秒的输入不在里面。
   * 存档失败不能拦住 AI 任务——安全网没兜住是小事，把功能卡死是大事。
   */
  const handleSnapshotBeforeAi = useCallback(
    async (taskType: string) => {
      const id = detailRef.current?.id;
      if (!id) return;
      try {
        await flushPending();
        await apiRevisions.create(id, { reason: "pre_ai", note: taskType });
      } catch {
        // 静默：这只是安全网
      }
    },
    [flushPending],
  );

  /** 从历史版本恢复后，把编辑器整体重置为那一版 */
  const handleRestored = useCallback((restored: ChapterDetail) => {
    detailRef.current = restored;
    setActiveDetail(restored);
    setDocEpoch((e) => e + 1); // 强制 ChapterEditor setContent
    setContextEpoch((e) => e + 1);
    setSaveState({ kind: "saved", at: Date.now() });
  }, []);

  // ---- 8) 强制覆盖 / 放弃本地（冲突解决）
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const handleResolveConflict = useCallback(
    async (mode: "discard" | "overwrite") => {
      if (!conflict || resolvingConflict) return;
      // 冲突是 PATCH 响应回来时才识别的，这期间用户可能已经切走了。
      // 全程按"冲突发生在哪一章"来处理，而不是"当前章"。
      const { chapterId, sentDoc } = conflict;
      const dropPending = () => {
        if (pendingDocRef.current?.chapterId === chapterId) {
          pendingDocRef.current = null;
        }
      };
      setResolvingConflict(true);
      try {
        if (mode === "discard") {
          // 先请求成功再关弹窗：失败时弹窗还在，用户仍有出路。
          // 之前是先关后请求，一失败 saveState 就永久停在 conflict 且无入口
          const fresh = await apiChapters.detail(chapterId);
          dropPending();
          setConflict(null);
          if (detailRef.current?.id !== chapterId) {
            setSaveState({ kind: "idle" });
            return;
          }
          detailRef.current = fresh;
          setActiveDetail(fresh);
          setDocEpoch((e) => e + 1); // 显式信号：强制编辑器重置为远端内容
          setSaveState({ kind: "saved", at: Date.now() });
          return;
        }
        // overwrite：先拿最新 version，再用同一份本地 doc 覆盖
        const fresh = await apiChapters.detail(chapterId);
        const updated = await apiChapters.update(chapterId, {
          version: fresh.version,
          contentJson: sentDoc,
          activeSeconds: 0,
        });
        dropPending();
        if (detailRef.current?.id === chapterId) {
          const next: ChapterDetail = {
            ...fresh,
            version: updated.version,
            wordCount: updated.wordCount,
            contentJson: sentDoc,
          };
          detailRef.current = next;
          setActiveDetail(next);
        }
        setChapters((rows) =>
          rows.map((r) =>
            r.id === updated.id
              ? { ...r, wordCount: updated.wordCount, version: updated.version }
              : r,
          ),
        );
        setConflict(null);
        setSaveState({ kind: "saved", at: Date.now() });
      } catch (e) {
        setSaveState({
          kind: "error",
          message: formatApiError(e, {
            fallback: mode === "discard" ? "拉取远端失败" : "覆盖失败",
          }),
        });
      } finally {
        setResolvingConflict(false);
      }
    },
    [conflict, resolvingConflict],
  );

  // 把卷的"x/y章"摘要数据算给 Sidebar 用
  const sidebarVolumes = useMemo(() => {
    return volumes.map((v) => {
      const its = chapters.filter((c) => c.volumeId === v.id);
      const done = its.filter((c) => c.status === "done").length;
      const target = v.targetChapters;
      // 实际章数超过目标时分母改用实际章数，否则会出现读不通的 "5/3章"
      const overflow = target != null && its.length > target;
      const total = overflow ? its.length : (target ?? its.length);
      return {
        id: v.id,
        title: v.title,
        // 分子分母必须是同一个口径。之前是「已完成 / 计划」，
        // 25 章的卷显示 "21/60章"，作者会读成"写了 21 章"——而最有用的
        // "已经写了多少章"根本没露面。改为「已写 / 计划」，完成数放进 hint。
        progress: target != null ? `${its.length}/${total}章` : `${its.length}章`,
        progressHint:
          target != null
            ? `本卷已写 ${its.length} 章 · 目标 ${target} 章 · 其中 ${done} 章已完稿`
            : `本卷已写 ${its.length} 章（未设目标章数）· 其中 ${done} 章已完稿`,
        chapters: its.map((c) => ({
          id: c.id,
          title: c.title,
          status: pickDisplayStatus(c),
          wordCount: c.wordCount,
        })),
      };
    });
  }, [volumes, chapters]);

  // work.words 是拉取那一刻的聚合值，整场写作都不会变；
  // 本地 chapters 的 wordCount 每次保存都会更新，用它才是实时的
  const totalWords = useMemo(
    () => chapters.reduce((sum, c) => sum + (c.wordCount ?? 0), 0),
    [chapters],
  );

  if (!workId || !work) {
    if (workId && loadError?.workId === workId) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-[13px]">
          <div className="text-text font-medium">作品加载失败</div>
          <div className="max-w-[420px] text-center text-text-mute text-[12.5px] leading-relaxed">
            {loadError.text}
          </div>
          <div className="mt-1 flex items-center gap-2">
            <button
              onClick={() => {
                setLoadError(null);
                setWorkReloadTick((t) => t + 1);
              }}
              className="px-3 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[12.5px] font-medium"
            >
              重试
            </button>
            <Link
              href="/works"
              className="px-3 h-9 inline-flex items-center rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft"
            >
              返回我的小说
            </Link>
          </div>
        </div>
      );
    }
    return (
      <div className="flex-1 flex items-center justify-center text-text-mute text-[13px]">
        正在加载作品…
      </div>
    );
  }

  return (
    <div className="flex-1 flex min-h-0 gap-2 p-2">
      {!focusMode && (
        <Sidebar
          volumes={sidebarVolumes}
          activeChapterId={activeChapterId ?? ""}
          totals={{
            words: totalWords,
            targetWords: work.targetWords,
            chapters: chapters.length,
          }}
          onChapterSelect={handleChapterSelect}
          onCreateChapter={handleCreateChapter}
          creatingChapter={creatingChapter}
          onDeleteChapter={handleDeleteChapter}
          onCreateVolume={() => setCreatingVolume(true)}
          onEditVolume={(id) => setEditingVolumeId(id)}
          onDeleteVolume={(id) => setPendingDeleteVolumeId(id)}
          onMoveChapter={async (id, direction) => {
            // 失败直接抛给 Sidebar 内联展示（它挨着 ↑↓ 按钮，比页面顶部的条幅更贴近操作）
            const res = await apiChapters.move(id, direction);
            if (!res.moved) {
              setNotice({
                kind: "info",
                text: "已经在本卷的首/末位了，跨卷调整请到大纲页",
              });
              return;
            }
            await reloadAfterMutation("章节顺序已更新");
          }}
        />
      )}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 gap-2">
        {draftOffer && draftOffer.chapterId === activeChapterId && (
          <div className="flex items-center gap-3 px-4 py-2.5 rounded-lg border border-warn/40 bg-warn/10 text-[12.5px]">
            <span className="text-text">
              发现这一章有一份 {new Date(draftOffer.at).toLocaleString()} 的本地草稿，比服务器上的新——上次可能没保存成功。
            </span>
            <button
              onClick={() => {
                const offer = draftOffer;
                setDraftOffer(null);
                // emitUpdate=true：恢复后照常走自动保存
                tiptap?.commands.setContent(offer.doc, { emitUpdate: true });
              }}
              disabled={!tiptap}
              className="ml-auto shrink-0 h-7 px-3 rounded-md bg-brand text-white text-[12px] disabled:opacity-50"
            >
              恢复本地草稿
            </button>
            <button
              onClick={() => {
                clearLocalDraft(draftOffer.chapterId);
                setDraftOffer(null);
              }}
              className="shrink-0 h-7 px-2 text-[12px] text-text-mute hover:text-text"
            >
              丢弃
            </button>
          </div>
        )}
        {notice && (
          <NoticeBar
            notice={notice}
            onRetry={
              notice.retry
                ? () => {
                    setNotice(null);
                    void flushPending();
                  }
                : undefined
            }
            onClose={() => setNotice(null)}
          />
        )}
        {detailError && (
          <div className="bg-panel rounded-xl shadow-md px-4 py-3 flex items-center gap-3">
            <span className="flex-1 text-[12.5px] text-danger leading-relaxed">
              {detailError.text}
            </span>
            {detailError.retryable && (
              <button
                onClick={() => setDetailReloadTick((t) => t + 1)}
                className="shrink-0 px-2.5 h-7 rounded-md border border-border text-[11.5px] text-text-soft hover:bg-bg"
              >
                重新加载
              </button>
            )}
          </div>
        )}
        <Editor
          workId={workId ?? undefined}
          chapter={activeDetail}
          loading={loadingDetail}
          saveState={saveState}
          onDocChange={handleDocChange}
          onEditorReady={setTiptap}
          onSaveGoal={handleSaveGoal}
          onSaveTitle={handleSaveTitle}
          onSaveStatus={handleSaveStatus}
          onRefreshSummary={handleRefreshSummary}
          onSnapshotBeforeAi={handleSnapshotBeforeAi}
          onCurrentSceneChange={setCurrentSceneId}
          onOpenRevisions={() => setRevisionsOpen(true)}
          firstSceneTitle={firstSceneTitle}
          onDeleteFirstScene={
            firstScene && sceneHasInfo(firstScene) ? () => setDeletingScene(firstScene) : undefined
          }
          docEpoch={docEpoch}
          focusMode={focusMode}
          onToggleFocusMode={toggleFocusMode}
          statusSlot={
            // 续写条并进编辑器底部状态栏：少占一整行，正文区更高。专注模式下不显示
            workId && activeChapterId ? (
              <AIContinueBar
                workId={workId}
                chapterId={activeChapterId}
                editor={tiptap}
                compact
              />
            ) : null
          }
        />
      </div>
      {!focusMode && (
        <RightPanel
          activeChapterId={activeChapterId ?? ""}
          workId={workId ?? undefined}
          chapters={chapters}
          contextEpoch={contextEpoch}
          sceneEpoch={sceneEpoch}
          currentSceneId={currentSceneId}
          currentGoal={activeDetail?.goal ?? null}
          onApplyGoal={handleSaveGoal}
          onJumpToScene={jumpToScene}
          onApplySceneSplits={applySceneSplits}
          onDeleteScene={setDeletingScene}
          onSceneUpdated={() => setSceneEpoch((n) => n + 1)}
          onInsertText={(text) => {
            tiptap?.chain().focus().insertContent(text).run();
          }}
        />
      )}

      {deletingScene && (
        <ConfirmDialog
          title={`删除场景「${deletingScene.title || "未命名"}」？`}
          description={
            deletingScene.id === leadSceneIdOf(deletingScene.chapterId)
              ? "会清空这一场的标题、地点、时间、视角和目标，不能撤销。正文不受影响。"
              : "这一场的分隔符和场景信息会被删掉，正文保留，并入上一场。"
          }
          confirmText="删除"
          tone="danger"
          onConfirm={() => void deleteScene(deletingScene)}
          onCancel={() => setDeletingScene(null)}
        />
      )}

      {activeChapterId && (
        <RevisionsDialog
          chapterId={activeChapterId}
          chapterTitle={activeDetail?.title ?? ""}
          open={revisionsOpen}
          onClose={() => setRevisionsOpen(false)}
          onRestored={handleRestored}
        />
      )}

      {conflict && (
        <ConflictDialog
          details={conflict.details}
          resolving={resolvingConflict}
          foreignChapter={
            conflict.chapterId === activeChapterId
              ? null
              : (chapters.find((c) => c.id === conflict.chapterId)?.title ??
                "其它章节")
          }
          onResolve={handleResolveConflict}
        />
      )}

      {creatingVolume && workId && (
        <VolumeFormDialog
          mode="create"
          onClose={() => setCreatingVolume(false)}
          onSubmit={async (input) => {
            await apiVolumes.create(workId, input);
            // 先刷新再关弹窗：反过来的话 reload 失败会写到已卸载的弹窗上，
            // 用户只看到"侧栏没有新卷"，会再建一个
            await reloadAfterMutation("卷已创建");
            setCreatingVolume(false);
          }}
        />
      )}
      {editingVolume && (
        <VolumeFormDialog
          mode="edit"
          initial={editingVolume}
          onClose={() => setEditingVolumeId(null)}
          onSubmit={async (input) => {
            await apiVolumes.update(editingVolume.id, input);
            await reloadAfterMutation("卷已保存");
            setEditingVolumeId(null);
          }}
        />
      )}
      {pendingDeleteVolume && (
        <DeleteVolumeDialog
          volume={pendingDeleteVolume}
          chapterCount={pendingDeleteVolume.chapterCount}
          fallbackVolumeTitle={deleteVolumeFallback?.title ?? null}
          onClose={() => setPendingDeleteVolumeId(null)}
          onConfirm={async () => {
            const removed = pendingDeleteVolume.title;
            const target = deleteVolumeFallback?.title;
            const res = await apiVolumes.remove(pendingDeleteVolume.id);
            const reloaded = await reloadAfterMutation(`《${removed}》已删除`);
            setPendingDeleteVolumeId(null);
            if (reloaded) {
              setNotice({
                kind: "info",
                text:
                  res.migratedChapters > 0
                    ? `已删除《${removed}》，${res.migratedChapters} 章已迁到${
                        target ? `《${target}》` : "相邻卷"
                      }`
                    : `已删除《${removed}》`,
              });
            }
            return res;
          }}
        />
      )}
    </div>
  );
}

function pickInitialChapter(
  list: ChapterSummary[],
  preferred: string | null,
): string | null {
  if (preferred && list.some((c) => c.id === preferred)) return preferred;
  const writing = list.find((c) => c.status === "writing");
  if (writing) return writing.id;
  const draft = list.find((c) => c.status === "draft");
  if (draft) return draft.id;
  return list[list.length - 1]?.id ?? null;
}

function pickDisplayStatus(c: ChapterSummary):
  | "done"
  | "writing"
  | "draft"
  | "warn"
  | "fire" {
  if (c.flags.includes("fire")) return "fire";
  if (c.flags.includes("warn")) return "warn";
  if (c.status === "done") return "done";
  if (c.status === "writing") return "writing";
  return "draft";
}

/** fetch keepalive 的 body 硬上限（规范值 64KB，超了直接抛错） */
const KEEPALIVE_MAX_BYTES = 64 * 1024;

function jsonByteLength(body: unknown): number {
  const json = JSON.stringify(body);
  if (typeof TextEncoder === "undefined") return json.length * 3; // CJK 在 UTF-8 里占 3 字节
  return new TextEncoder().encode(json).length;
}

// ---- 状态机 ----
export type SaveState =
  | { kind: "idle" }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "saved"; at: number }
  | { kind: "conflict" }
  | { kind: "error"; message: string };

/** 待保存的正文 + 它属于哪一章（写入令牌） */
interface PendingDoc {
  chapterId: string;
  doc: ProseMirrorDoc;
}

interface ConflictState {
  /** 冲突发生在哪一章：解决时要写回它，而不是"当前章" */
  chapterId: string;
  sentDoc: ProseMirrorDoc;
  details: Record<string, unknown> | null;
}

/** 章节详情加载失败。章被删了就没有重试的意义，只能引导另选一章 */
interface DetailError {
  text: string;
  retryable: boolean;
}

/** 页面级提示：操作结果与非致命错误都走这一条通道 */
interface Notice {
  kind: "error" | "info";
  text: string;
  /** 保存失败专用：给一个"立即重试"按钮 */
  retry?: boolean;
}

function NoticeBar({
  notice,
  onRetry,
  onClose,
}: {
  notice: Notice;
  onRetry?: () => void;
  onClose: () => void;
}) {
  const danger = notice.kind === "error";
  return (
    <div
      role="status"
      className={`rounded-xl shadow-md px-4 py-2.5 flex items-center gap-3 text-[12.5px] ${
        danger ? "bg-danger/10 text-danger" : "bg-panel text-text-soft"
      }`}
    >
      <span className="flex-1 leading-relaxed">{notice.text}</span>
      {onRetry && (
        <button
          onClick={onRetry}
          className={`shrink-0 px-2.5 h-7 rounded-md border text-[11.5px] ${
            danger
              ? "border-danger/40 hover:bg-danger/10"
              : "border-border text-text-soft hover:bg-bg"
          }`}
        >
          立即重试
        </button>
      )}
      <button
        onClick={onClose}
        aria-label="关闭提示"
        className="shrink-0 w-6 h-6 grid place-items-center rounded-md text-[13px] opacity-60 hover:opacity-100"
      >
        ✕
      </button>
    </div>
  );
}

function ConflictDialog({
  details,
  foreignChapter,
  resolving,
  onResolve,
}: {
  details: Record<string, unknown> | null;
  /** 非空 = 冲突属于另一章（弹窗出现前用户已切走） */
  foreignChapter: string | null;
  resolving: boolean;
  onResolve: (mode: "discard" | "overwrite") => void;
}) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        className="w-[440px] bg-panel rounded-xl shadow-xl p-5"
      >
        <div className="text-[15px] font-semibold text-text">
          检测到远端版本更新
        </div>
        <div className="mt-2 text-[12.5px] text-text-soft leading-relaxed">
          其它会话已经修改了这一章。
          {foreignChapter ? (
            <span className="block mt-1 text-warn">
              该冲突属于《{foreignChapter}》，你已经切到别的章节了；
              下面两个操作都只作用于那一章。
            </span>
          ) : null}
          {details ? (
            <span className="block mt-1 text-text-mute">
              远端版本：{String(details.current ?? "?")} · 你的基线：
              {String(details.sent ?? "?")}
            </span>
          ) : null}
          为避免覆盖别人的修改，请选择如何处理：
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={() => onResolve("discard")}
            disabled={resolving}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            {resolving ? "处理中…" : "放弃我的修改 · 拉取远端"}
          </button>
          <button
            onClick={() => onResolve("overwrite")}
            disabled={resolving}
            className="px-3 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[12.5px] font-medium disabled:opacity-60"
          >
            {resolving ? "处理中…" : "用我的修改覆盖"}
          </button>
        </div>
      </div>
    </div>
  );
}
