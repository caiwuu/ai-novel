"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ErrorCode } from "@ai-novel/shared";
import {
  ApiError,
  apiAuth,
  apiBase,
  apiChapters,
  apiExports,
  apiNotifications,
  apiQuota,
  apiSettings,
  apiWorks,
  type ExportFormat,
  type ExportScope,
  type ExportTaskDTO,
  type NotificationCategory,
  type NotificationDTO,
  type QuotaUsageResponse,
  type UserSettingsDTO,
  type WorkSummary,
} from "@/lib/api";
import { formatWords, progressPercent, relativeTime } from "@/lib/format";
import { formatApiError } from "@/lib/format-error";
import { useAuth } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme-context";
import { CommandPalette } from "./CommandPalette";
import { BackupImport } from "./BackupImport";
import { setLiveWordCountMode } from "@/lib/pm-plaintext";
import { comboKeys, useShortcut, useShortcutBinding } from "@/lib/shortcuts";
import { ShortcutSettings } from "./ShortcutSettings";
import {
  IconLogo,
  IconChevronDown,
  IconEdit,
  IconCompose,
  IconAnalyze,
  IconExport,
  IconSettings,
  IconHelp,
  IconBell,
  IconPlus,
  IconAlertTriangle,
  IconInfo,
  IconPackage,
  IconSparkle,
  IconGoogle,
  IconGithub,
} from "./icons";

const tabs = [
  { href: "/write", label: "写作", icon: IconEdit, match: ["/write"] },
  { href: "/compose", label: "构思", icon: IconCompose, match: ["/compose", "/characters", "/world", "/outline", "/impact"] },
  { href: "/analyze", label: "分析", icon: IconAnalyze, match: ["/analyze"] },
];

export function TopBar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activeWorkId = searchParams.get("work");
  const activeChapterId = searchParams.get("chapter");
  const [paletteOpen, setPaletteOpen] = useState(false);
  // id 只用来让连按同一个键时也能刷新计时器（文案相同则对象不变，effect 不会重跑）
  const [hint, setHint] = useState<{ id: number; text: string } | null>(null);

  // (work) 路由组此前没有任何全局按键监听，⌘K 会被浏览器抢去聚焦地址栏、
  // ⌘S 会弹出"存储网页"对话框——后者对写作软件尤其容易让人以为稿子没存上。
  // 绑定可在「设置 → 快捷键」修改，见 lib/shortcuts.ts
  useShortcut("palette", () => setPaletteOpen((v) => !v), { respectDefaultPrevented: true });
  // 全局兜底：只在当前页没有自己的「保存」处理时才走到这里
  // （写作页在 capture 阶段就 preventDefault 并真的保存了）。
  useShortcut(
    "save",
    () => setHint({ id: Date.now(), text: "本页内容会自动保存，无需手动保存" }),
    { respectDefaultPrevented: true },
  );

  useEffect(() => {
    if (!hint) return;
    const id = setTimeout(() => setHint(null), 2400);
    return () => clearTimeout(id);
  }, [hint]);

  return (
    <header className="h-14 bg-panel border-b border-border flex items-center justify-between px-5 shrink-0">
      <div className="flex items-center gap-6 min-w-0">
        <Link href="/" className="flex items-center gap-2 shrink-0 whitespace-nowrap" title="返回工作台">
          <div className="w-7 h-7 rounded-lg bg-brand text-white grid place-items-center shrink-0">
            <IconLogo width={16} height={16} />
          </div>
          <span className="font-semibold text-[15px]">AI小说工坊</span>
        </Link>

        <ProjectSwitcher />
      </div>

      <nav className="flex items-center gap-1 bg-bg rounded-lg p-1 shrink-0">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = t.match.some((p) =>
            pathname === p || pathname.startsWith(p + "/"),
          );
          // 写作 / 构思 / 分析 都是 (work) 子路由，活跃 work 维度需要保留
          const href =
            activeWorkId && t.href !== "/" ? `${t.href}?work=${activeWorkId}` : t.href;
          return (
            <Link
              key={t.href}
              href={href}
              className={`flex items-center gap-1.5 px-4 py-1.5 rounded-md text-[13px] transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? "bg-panel text-brand shadow-sm font-medium"
                  : "text-text-soft hover:text-text"
              }`}
            >
              <Icon width={14} height={14} />
              {t.label}
            </Link>
          );
        })}
      </nav>

      <div className="flex items-center gap-3 shrink-0">
        <ExportMenu workId={activeWorkId} chapterId={activeChapterId} />
        <SettingsMenu />
        <HelpMenu />
        <NotificationMenu />
        <UserMenu />
      </div>

      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
      {hint && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 px-4 h-9 inline-flex items-center rounded-md bg-text text-bg text-[12.5px] shadow-lg z-[60]">
          {hint.text}
        </div>
      )}
    </header>
  );
}

/**
 * 后端给的 link / downloadUrl 都是 /api/v1 前缀的相对路径。
 * 开发时前端在 :3000、API 在 :4000 且没有 rewrites，必须重写到 API host 才能打开。
 */
function apiHref(path: string): string {
  return path.startsWith("http")
    ? path
    : `${apiBase()}${path.replace(/^\/api\/v1/, "")}`;
}

type ExportRangeKey = "all" | "volume" | "chapter";

interface ExportFormatItem {
  key: ExportFormat;
  label: string;
  desc: string;
}

const exportFormats: ExportFormatItem[] = [
  { key: "txt", label: "导出 TXT", desc: "单一 .txt 文件" },
  { key: "markdown", label: "导出 Markdown", desc: "按章节分文件 + zip" },
  { key: "epub", label: "导出 EPUB", desc: "标准电子书格式" },
  { key: "pdf", label: "导出 PDF", desc: "排版美化版" },
  { key: "report_pdf", label: "导出全书统计报告", desc: "体检 + 统计的 PDF" },
];

const exportRanges: { key: ExportRangeKey; label: string }[] = [
  { key: "all", label: "全书" },
  { key: "volume", label: "当前卷" },
  { key: "chapter", label: "仅当前章" },
];

function useDismissable(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  return ref;
}

/**
 * 手写遮罩层（设置抽屉 / 两个 Dialog）用的 Escape 关闭。
 * 下拉菜单走 useDismissable 已自带 Escape，这里只补上没有外部点击语义的弹层。
 */
function useEscapeClose(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
}

/** 前台轮询次数上限：800ms × 220 ≈ 3 分钟。页面在后台时不计数，避免误判超时 */
const EXPORT_POLL_MAX_ATTEMPTS = 220;
/** 连续多少次请求异常就判定为失败，避免接口持续 500 时无限重试 */
const EXPORT_POLL_MAX_ERRORS = 3;

/**
 * 导出下拉
 *
 * 行为：
 *   1) 选格式 → POST /works/:id/exports → 拿到 taskId 后立即在菜单底部显示"进行中"卡
 *   2) 800ms 一次轮询 GET /exports/:id 直到 succeeded / failed
 *   3) 成功：自动触发浏览器下载 + 卡片转"完成"态（保留 5s）
 *   4) 失败 / 超时 / 接口连续报错：卡片转"失败"态并给出原因，轮询停止
 *
 * 通知中心同时也会写一条 task 通知；用户可能切到通知去拿。
 */
function ExportMenu({
  workId,
  chapterId,
}: {
  workId: string | null;
  chapterId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<ExportRangeKey>("all");
  const ref = useDismissable(open, () => setOpen(false));
  const [pending, setPending] = useState<ExportTaskDTO[]>([]);
  const [creating, setCreating] = useState<ExportFormat | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  const pendingRef = useRef<ExportTaskDTO[]>([]);
  const attempts = useRef(new Map<string, number>());
  const errorStreak = useRef(new Map<string, number>());

  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  // 离开章节后「当前卷 / 仅当前章」已经无从谈起：显示与导出统一按全书处理，
  // 而不是让按钮维持高亮、拿到的却静默变成整本书
  const effectiveRange: ExportRangeKey = chapterId ? range : "all";

  const hasRunning = pending.some(
    (t) => t.status === "pending" || t.status === "running",
  );

  useEffect(() => {
    if (!hasRunning) return;
    const id = setInterval(async () => {
      // 标签页在后台时不发请求，也不消耗重试次数
      if (typeof document !== "undefined" && document.hidden) return;
      const snapshot = pendingRef.current;
      const next = await Promise.all(
        snapshot.map(async (t): Promise<ExportTaskDTO> => {
          if (t.status === "succeeded" || t.status === "failed") return t;
          const tried = (attempts.current.get(t.id) ?? 0) + 1;
          attempts.current.set(t.id, tried);
          if (tried > EXPORT_POLL_MAX_ATTEMPTS) {
            return {
              ...t,
              status: "failed",
              errorMessage: "生成超时，可稍后到通知中心查看结果",
            };
          }
          try {
            const fresh = await apiExports.get(t.id);
            errorStreak.current.delete(t.id);
            return fresh;
          } catch (e) {
            const streak = (errorStreak.current.get(t.id) ?? 0) + 1;
            errorStreak.current.set(t.id, streak);
            if (streak < EXPORT_POLL_MAX_ERRORS) return t;
            return {
              ...t,
              status: "failed",
              errorMessage: formatApiError(e, {
                fallback: "无法获取导出进度，请稍后重试",
              }),
            };
          }
        }),
      );
      // 按 id 合并，避免覆盖掉这一轮 await 期间新加入的任务
      setPending((cur) => cur.map((t) => next.find((n) => n.id === t.id) ?? t));
      // 成功的自动触发下载（仅一次）
      for (let i = 0; i < snapshot.length; i++) {
        if (
          snapshot[i].status !== "succeeded" &&
          next[i].status === "succeeded" &&
          next[i].downloadUrl
        ) {
          triggerBrowserDownload(next[i]);
        }
      }
    }, 800);
    return () => clearInterval(id);
  }, [hasRunning]);

  // 完成 5s 后自动收掉
  useEffect(() => {
    if (pending.length === 0) return;
    const finished = pending.some(
      (t) => t.status === "succeeded" || t.status === "failed",
    );
    if (!finished) return;
    const id = setTimeout(() => {
      setPending((cur) =>
        cur.filter(
          (t) => t.status !== "succeeded" && t.status !== "failed",
        ),
      );
    }, 5000);
    return () => clearTimeout(id);
  }, [pending]);

  const startExport = async (format: ExportFormat) => {
    if (!workId || creating) return;
    setMenuError(null);
    setCreating(format);
    try {
      let scope: ExportScope = "full";
      let scopeId: string | undefined;
      // 范围拿不到 scopeId 时宁可报错也不静默降级成整本书——
      // 一本 65 万字的书导成 PDF，用户要等十几秒打开才发现拿错了
      if (effectiveRange === "chapter") {
        if (!chapterId) throw new Error("请先在写作页打开一个章节，再选「仅当前章」");
        scope = "chapter";
        scopeId = chapterId;
      } else if (effectiveRange === "volume") {
        if (!chapterId) throw new Error("请先在写作页打开一个章节，再选「当前卷」");
        const detail = await apiChapters.detail(chapterId);
        scope = "volume";
        scopeId = detail.volumeId;
      }
      const r = await apiExports.create(workId, { format, scope, scopeId });
      attempts.current.set(r.taskId, 0);
      errorStreak.current.delete(r.taskId);
      // 用 placeholder DTO 占位（status=pending），下次轮询会被替换
      setPending((cur) => [
        ...cur,
        {
          id: r.taskId,
          workId,
          workTitle: "",
          format,
          scope,
          scopeId: scopeId ?? null,
          status: "pending",
          progress: 0,
          downloadUrl: null,
          fileMime: null,
          fileSizeBytes: null,
          expiresAt: null,
          errorCode: null,
          errorMessage: null,
          startedAt: null,
          finishedAt: null,
          createdAt: new Date().toISOString(),
        },
      ]);
    } catch (e) {
      setMenuError(formatApiError(e, { fallback: "导出失败，请重试" }));
    } finally {
      setCreating(null);
    }
  };

  const disabled = !workId;

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] transition-colors ${
          open ? "bg-bg text-text" : "text-text-soft hover:bg-bg"
        } ${disabled ? "opacity-50 cursor-not-allowed" : ""}`}
        title={disabled ? "请先选择作品" : "导出当前作品"}
      >
        <IconExport width={14} height={14} />
        导出
        {pending.some((t) => t.status === "pending" || t.status === "running") && (
          <span className="w-1.5 h-1.5 rounded-full bg-brand animate-pulse" />
        )}
        <IconChevronDown width={12} height={12} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 w-[300px] bg-panel border border-border rounded-lg shadow-lg z-50 py-1.5">
          <div className="px-3 pt-1.5 pb-1 text-[10.5px] text-text-mute uppercase tracking-wide">
            导出范围
          </div>
          <div className="px-2 pb-2 flex items-center gap-0.5 p-0.5 mx-1 bg-bg rounded-md">
            {exportRanges.map((r) => {
              const active = effectiveRange === r.key;
              const disabledRange = r.key !== "all" && !chapterId;
              return (
                <button
                  key={r.key}
                  onClick={() => !disabledRange && setRange(r.key)}
                  disabled={disabledRange}
                  className={`flex-1 h-7 rounded text-[12px] transition-colors ${
                    active
                      ? "bg-panel text-text font-medium shadow-sm"
                      : "text-text-soft hover:text-text"
                  } ${disabledRange ? "opacity-40 cursor-not-allowed" : ""}`}
                  title={
                    disabledRange ? "请在写作页打开一个章节后再用此选项" : ""
                  }
                >
                  {r.label}
                </button>
              );
            })}
          </div>
          <div className="px-3 pt-1 pb-1 text-[10.5px] text-text-mute uppercase tracking-wide">
            格式
          </div>
          {exportFormats.map((f) => (
            <button
              key={f.key}
              onClick={() => void startExport(f.key)}
              disabled={creating !== null}
              className={`w-full px-3 py-1.5 text-left flex items-center gap-2 ${
                creating !== null
                  ? "opacity-50 cursor-not-allowed"
                  : "hover:bg-bg"
              }`}
            >
              <div className="flex-1 min-w-0">
                <div className="text-[13px] text-text">{f.label}</div>
                <div className="text-[11px] text-text-mute truncate">
                  {f.desc}
                </div>
              </div>
              {creating === f.key && (
                <span className="w-3 h-3 border-2 border-brand border-t-transparent rounded-full animate-spin shrink-0" />
              )}
            </button>
          ))}
          {menuError && (
            <div className="mx-2 mt-1 mb-0.5 px-2.5 py-1.5 rounded bg-danger/10 text-[11.5px] text-danger leading-relaxed">
              {menuError}
            </div>
          )}
          {pending.length > 0 && (
            <>
              <div className="border-t border-border-soft my-1" />
              <div className="px-3 pt-1 pb-1 text-[10.5px] text-text-mute uppercase tracking-wide">
                进行中
              </div>
              {pending.map((t) => (
                <ExportPendingRow key={t.id} task={t} />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ExportPendingRow({ task }: { task: ExportTaskDTO }) {
  const labelMap: Record<ExportFormat, string> = {
    txt: "TXT",
    markdown: "Markdown",
    epub: "EPUB",
    pdf: "PDF",
    report_pdf: "体检报告",
  };
  if (task.status === "succeeded") {
    return (
      <a
        href={apiExports.downloadHref(task.id)}
        download
        className="block px-3 py-1.5 hover:bg-bg text-[12px]"
      >
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-success" />
          <span className="text-text">{labelMap[task.format]}</span>
          <span className="text-text-mute">
            {task.fileSizeBytes ? formatBytes(task.fileSizeBytes) : ""}
          </span>
          <span className="ml-auto text-brand">下载 →</span>
        </div>
      </a>
    );
  }
  if (task.status === "failed") {
    return (
      <div className="px-3 py-1.5 text-[12px]">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-danger" />
          <span className="text-text">{labelMap[task.format]}</span>
          <span className="ml-auto text-danger shrink-0">失败</span>
        </div>
        <div className="text-text-mute text-[11px] mt-0.5 leading-relaxed">
          {exportFailureText(task)}
        </div>
      </div>
    );
  }
  return (
    <div className="px-3 py-1.5 text-[12px] flex items-center gap-2">
      <span className="w-3 h-3 border-2 border-brand border-t-transparent rounded-full animate-spin" />
      <span className="text-text">{labelMap[task.format]}</span>
      <span className="text-text-mute">
        {task.status === "running" ? "生成中…" : "排队中…"}
      </span>
    </div>
  );
}

/** 导出任务的失败原因：优先把后端错误码翻成中文，其次才用原始 message */
function exportFailureText(task: ExportTaskDTO): string {
  const fallback = task.errorMessage ?? "导出失败，请重试";
  if (!task.errorCode) return fallback;
  return formatApiError(
    new ApiError({
      code: task.errorCode as ErrorCode,
      message: task.errorMessage ?? "",
      status: 500,
    }),
    { fallback },
  );
}

function triggerBrowserDownload(task: ExportTaskDTO) {
  if (!task.downloadUrl) return;
  const a = document.createElement("a");
  a.href = apiHref(task.downloadUrl);
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

type NotificationFilter = "all" | NotificationCategory;

const notificationFilters: { key: NotificationFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "task", label: "任务" },
  { key: "analysis", label: "体检" },
  { key: "system", label: "系统" },
  { key: "mention", label: "提及我" },
];

const NOTIFICATION_PAGE = 30;

/**
 * 通知中心
 *
 * 行为：
 *   - 打开时拉首屏 30 条 + unreadCount，底部「加载更多」消费 nextCursor
 *   - 关闭后 30s 自动后台刷一次（只保留 unreadCount 红点；页面在后台时跳过）
 *   - 点单条 → POST /:id/read 标读（乐观更新 + 失败回滚），并在 link 存在时跳转
 *   - 顶部"全部标为已读"
 *   - 分类 chip 走服务端筛选，否则"这一类不在已加载的 30 条里"会被渲染成"暂无通知"
 */
export function NotificationMenu() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationDTO[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [cat, setCat] = useState<NotificationFilter>("all");
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const ref = useDismissable(open, () => setOpen(false));

  // 后台 30s 刷红点
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const r = await apiNotifications.list({ limit: 1 });
        if (alive) setUnread(r.unreadCount);
      } catch {
        /* ignore */
      }
    };
    void tick();
    const id = setInterval(tick, 30_000);
    const onVisible = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  /** 重新拉首屏前先清空，避免上一批数据 / 上一条错误停留在新条件下 */
  const resetFeed = () => {
    setItems(null);
    setError(null);
  };

  // 打开 / 切分类 / 重试时拉首屏
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void (async () => {
      try {
        const r = await apiNotifications.list({
          limit: NOTIFICATION_PAGE,
          category: cat === "all" ? undefined : cat,
        });
        if (!alive) return;
        setItems(r.items);
        setUnread(r.unreadCount);
        setCursor(r.nextCursor);
      } catch (e) {
        if (!alive) return;
        setItems([]);
        setCursor(null);
        setError(formatApiError(e, { fallback: "通知加载失败" }));
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, cat, reloadTick]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await apiNotifications.list({
        limit: NOTIFICATION_PAGE,
        cursor,
        category: cat === "all" ? undefined : cat,
      });
      setItems((cur) => [...(cur ?? []), ...r.items]);
      setUnread(r.unreadCount);
      setCursor(r.nextCursor);
      setError(null);
    } catch (e) {
      setError(formatApiError(e, { fallback: "加载更多失败" }));
    } finally {
      setLoadingMore(false);
    }
  };

  // 乐观更新 + 精确回滚：只还原本次动作改过的那几条，
  // 避免整表回滚把期间「加载更多」拿到的新页面一起抹掉
  const markAllRead = async () => {
    const touched = new Set((items ?? []).filter((n) => !n.readAt).map((n) => n.id));
    if (touched.size === 0) return;
    const prevUnread = unread;
    const now = new Date().toISOString();
    setItems((cur) => (cur ?? []).map((n) => ({ ...n, readAt: n.readAt ?? now })));
    setUnread(0);
    try {
      await apiNotifications.readAll();
    } catch (e) {
      setItems((cur) =>
        (cur ?? []).map((n) => (touched.has(n.id) ? { ...n, readAt: null } : n)),
      );
      setUnread(prevUnread);
      setError(formatApiError(e, { fallback: "标记已读失败" }));
    }
  };

  const markRead = async (n: NotificationDTO) => {
    if (!n.readAt) {
      setItems((cur) =>
        (cur ?? []).map((x) =>
          x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x,
        ),
      );
      setUnread((u) => Math.max(0, u - 1));
      try {
        await apiNotifications.read(n.id);
      } catch (e) {
        setItems((cur) =>
          (cur ?? []).map((x) => (x.id === n.id ? { ...x, readAt: null } : x)),
        );
        setUnread((u) => u + 1);
        setError(formatApiError(e, { fallback: "标记已读失败" }));
      }
    }
    if (n.link) {
      // 后端返的 link 当前形如 "/api/v1/exports/:id/download" 或前端路由
      if (exportLinkExpired(n)) {
        setError("这个导出文件的下载链接已过期，请在顶栏「导出」里重新导出");
        return;
      }
      if (n.link.startsWith("/api/v1/")) {
        const a = document.createElement("a");
        a.href = apiHref(n.link);
        a.download = "";
        a.click();
      } else if (n.link.startsWith("/")) {
        // 前端路由：走 SPA 导航，整页刷新会丢掉编辑器未 flush 的状态
        setOpen(false);
        router.push(n.link);
      } else {
        setError("这条通知的跳转地址无法识别");
      }
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => {
          if (!open) resetFeed();
          setOpen((v) => !v);
        }}
        aria-label={unread > 0 ? `通知（${unread} 条未读）` : "通知"}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`w-8 h-8 grid place-items-center rounded-md relative transition-colors ${
          open ? "bg-bg text-text" : "text-text-soft hover:bg-bg"
        }`}
      >
        <IconBell width={16} height={16} />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-danger text-white text-[9px] leading-none grid place-items-center ring-2 ring-panel">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 w-[360px] bg-panel border border-border rounded-lg shadow-lg z-50 flex flex-col max-h-[480px]">
          <div className="px-4 py-3 border-b border-border-soft flex items-center justify-between">
            <span className="text-[13px] font-semibold">通知</span>
            <button
              onClick={() => void markAllRead()}
              disabled={unread === 0}
              className="text-[11.5px] text-text-soft hover:text-brand disabled:opacity-40 disabled:cursor-not-allowed"
            >
              全部标为已读
            </button>
          </div>
          <div className="px-3 pt-2 pb-2 flex items-center gap-1 border-b border-border-soft">
            {notificationFilters.map((c) => {
              const active = cat === c.key;
              return (
                <button
                  key={c.key}
                  onClick={() => {
                    if (c.key === cat) return;
                    resetFeed();
                    setCat(c.key);
                  }}
                  className={`px-2.5 h-6 rounded-full text-[11.5px] transition-colors ${
                    active
                      ? "bg-brand-soft text-brand font-medium"
                      : "bg-bg text-text-soft hover:text-text"
                  }`}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
          {error && (
            <div className="mx-3 mt-2 px-3 py-2 rounded-lg bg-danger/10 flex items-center gap-2">
              <span className="flex-1 text-[11.5px] text-danger">{error}</span>
              <button
                onClick={() => {
                  resetFeed();
                  setReloadTick((t) => t + 1);
                }}
                className="text-[11.5px] text-danger underline underline-offset-2 shrink-0"
              >
                重试
              </button>
            </div>
          )}
          <div className="flex-1 overflow-y-auto">
            {items === null ? (
              <div className="py-12 text-center text-text-mute text-[12.5px]">
                加载中…
              </div>
            ) : items.length === 0 ? (
              <div className="py-12 text-center text-text-mute text-[12.5px]">
                {cat === "all" ? "暂无通知" : "这个分类下还没有通知"}
              </div>
            ) : (
              <ul>
                {items.map((n) => (
                  <li
                    key={n.id}
                    onClick={() => void markRead(n)}
                    className="px-4 py-3 border-b border-border-soft last:border-0 hover:bg-bg cursor-pointer flex items-center gap-2"
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        n.readAt ? "bg-transparent" : "bg-brand"
                      }`}
                    />
                    <NotificationIcon category={n.category} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 mb-0.5">
                        <span className="text-[12.5px] font-medium text-text truncate">
                          {n.title}
                        </span>
                        <span className="text-[10.5px] text-text-mute shrink-0 ml-auto">
                          {relativeTime(n.createdAt)}
                        </span>
                      </div>
                      {n.summary && (
                        <p className="text-[11.5px] text-text-soft line-clamp-2 leading-relaxed">
                          {exportLinkExpired(n)
                            ? n.summary.replace(/链接\s*\d+\s*分钟内有效/, "下载链接已过期")
                            : n.summary}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {cursor && (
              <button
                onClick={() => void loadMore()}
                disabled={loadingMore}
                className="w-full py-2.5 text-[12px] text-brand hover:bg-bg disabled:opacity-50 disabled:cursor-not-allowed border-t border-border-soft"
              >
                {loadingMore ? "加载中…" : "加载更多"}
              </button>
            )}
          </div>
          <div className="px-4 py-2.5 border-t border-border-soft text-[11.5px]">
            <span className="text-text-mute">
              {items === null
                ? ""
                : `已加载 ${items.length} 条${cursor ? "（还有更多）" : ""} · ${unread} 条未读`}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function NotificationIcon({ category }: { category: NotificationCategory }) {
  // task = 任务（用包裹图标），analysis = 体检（警告），system / mention = 信息
  const map: Record<
    NotificationCategory,
    { color: string; Icon: typeof IconPackage }
  > = {
    task: { color: "bg-brand-soft text-brand", Icon: IconPackage },
    analysis: { color: "bg-warn/15 text-warn", Icon: IconAlertTriangle },
    system: { color: "bg-bg text-text-soft", Icon: IconInfo },
    mention: { color: "bg-bg text-text-soft", Icon: IconInfo },
  };
  const { color, Icon } = map[category];
  return (
    <span
      className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${color}`}
    >
      <Icon width={14} height={14} />
    </span>
  );
}

/** 后端 works 列表 limit 上限是 50（超限直接 400，不是 clamp） */
const PROJECT_SWITCHER_LIMIT = 50;

function ProjectSwitcher() {
  const [open, setOpen] = useState(false);
  const [works, setWorks] = useState<WorkSummary[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  // 当前作品排在列表之外时单独补拉一次，否则顶栏会显示成"选择作品"
  const [activeFallback, setActiveFallback] = useState<WorkSummary | null>(null);
  const ref = useDismissable(open, () => setOpen(false));
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const activeWorkId = searchParams.get("work");

  // 仅在写作页或与 work 相关的页面才显示作品名
  const showsWork = useMemo(
    () => Boolean(activeWorkId) || pathname.startsWith("/write"),
    [activeWorkId, pathname],
  );

  useEffect(() => {
    if (!showsWork) return;
    let alive = true;
    apiWorks
      .list({ limit: PROJECT_SWITCHER_LIMIT })
      .then((res) => {
        if (!alive) return;
        setWorks(res.items);
        setHasMore(Boolean(res.nextCursor));
      })
      .catch(() => alive && setWorks([]));
    return () => {
      alive = false;
    };
  }, [showsWork, activeWorkId]);

  useEffect(() => {
    if (!activeWorkId || !works) return;
    if (works.some((w) => w.id === activeWorkId)) return;
    let alive = true;
    apiWorks
      .detail(activeWorkId)
      .then((d) => alive && setActiveFallback(d))
      .catch(() => {
        /* 拿不到就维持"选择作品"，不值得为此打断顶栏 */
      });
    return () => {
      alive = false;
    };
  }, [activeWorkId, works]);

  if (!showsWork) {
    return null;
  }

  const active = activeWorkId
    ? works?.find((w) => w.id === activeWorkId) ??
      (activeFallback?.id === activeWorkId ? activeFallback : null)
    : null;
  const others = works ? works.filter((w) => w.id !== activeWorkId) : [];

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex items-center gap-1.5 text-[13px] transition-colors ${
          open ? "text-text" : "text-text-soft hover:text-text"
        }`}
      >
        <span>
          {active
            ? active.title
            : activeWorkId && works === null
              ? "加载中…"
              : "选择作品"}
        </span>
        <IconChevronDown width={14} height={14} />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-2 w-[300px] bg-panel border border-border rounded-lg shadow-lg z-50">
          {active && (
            <div className="px-4 py-3 border-b border-border-soft">
              <div className="text-[10.5px] text-text-mute uppercase tracking-wide mb-1">
                当前作品
              </div>
              <div className="flex items-center gap-2.5">
                <div
                  className="w-9 h-9 rounded-lg shrink-0"
                  style={{ backgroundColor: active.coverColor }}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-medium text-text truncate">
                    {active.title}
                  </div>
                  <div className="text-[11px] text-text-mute">
                    {formatWords(active.words)} · {progressPercent(active.progress)}%
                  </div>
                  <div className="h-1 bg-bg rounded-full overflow-hidden mt-1.5">
                    <div
                      className="h-full bg-gradient-to-r from-brand to-pink-400"
                      style={{ width: `${progressPercent(active.progress)}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
          <div className="py-1.5 max-h-[280px] overflow-y-auto">
            <div className="px-4 py-1.5 text-[10.5px] text-text-mute uppercase tracking-wide">
              最近编辑
              {hasMore && (
                <span className="ml-1.5 normal-case tracking-normal">
                  · 仅显示最近 {PROJECT_SWITCHER_LIMIT} 部
                </span>
              )}
            </div>
            {others.length === 0 && (
              <div className="px-4 py-3 text-[12px] text-text-mute">
                {works ? "没有更多作品" : "加载中…"}
              </div>
            )}
            {others.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  // 保留当前所在的子页面，只换 work（原来固定跳 /write，
                  // 在 /compose 对比两本书时会被扔进写作页）
                  const base = pathname.startsWith("/write")
                    ? "/write"
                    : pathname;
                  router.push(`${base}?work=${p.id}`);
                  setOpen(false);
                }}
                className="w-full px-4 py-2 hover:bg-bg flex items-center gap-2.5 text-left"
              >
                <div
                  className="w-7 h-7 rounded-md shrink-0"
                  style={{ backgroundColor: p.coverColor }}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] text-text truncate">{p.title}</div>
                  <div className="text-[11px] text-text-mute truncate">
                    {formatWords(p.words)} · {relativeTime(p.lastEditAt)}
                  </div>
                </div>
              </button>
            ))}
          </div>
          <div className="border-t border-border-soft py-1">
            <Link
              href="/works"
              onClick={() => setOpen(false)}
              className="w-full px-4 py-2 hover:bg-bg flex items-center gap-2 text-left text-[12.5px] text-text-soft"
            >
              查看全部作品 →
            </Link>
            <Link
              href="/works/new"
              onClick={() => setOpen(false)}
              className="w-full px-4 py-2 hover:bg-bg flex items-center gap-2 text-left text-[12.5px] text-brand font-medium"
            >
              <IconPlus width={12} height={12} />
              新建作品
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

type SettingsTab =
  | "writing"
  | "shortcut"
  | "appearance"
  | "data"
  | "usage";

const settingsTabs: { key: SettingsTab; label: string }[] = [
  { key: "writing", label: "写作偏好" },
  { key: "shortcut", label: "快捷键" },
  { key: "appearance", label: "外观" },
  { key: "usage", label: "使用情况" },
  { key: "data", label: "数据" },
];

export function SettingsMenu() {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<SettingsTab>("writing");
  useEscapeClose(open, () => setOpen(false));

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        aria-label="设置"
        aria-haspopup="dialog"
        aria-expanded={false}
        className="w-8 h-8 grid place-items-center rounded-md text-text-soft hover:bg-bg"
      >
        <IconSettings width={16} height={16} />
      </button>
    );
  }

  return (
    <>
      <button
        onClick={() => setOpen(false)}
        aria-label="设置"
        aria-haspopup="dialog"
        aria-expanded
        className="w-8 h-8 grid place-items-center rounded-md bg-bg text-text"
      >
        <IconSettings width={16} height={16} />
      </button>
      <div className="fixed inset-0 z-40">
        <div
          className="absolute inset-0 bg-black/40"
          onClick={() => setOpen(false)}
        />
        <aside className="absolute right-0 top-0 bottom-0 w-[680px] max-w-[95vw] bg-panel shadow-xl flex">
          <nav className="w-[160px] border-r border-border-soft p-3 space-y-0.5">
            <div className="px-2 pb-2 text-[13px] font-semibold">设置</div>
            {settingsTabs.map((g) => {
              const isActive = g.key === active;
              return (
                <button
                  key={g.key}
                  onClick={() => setActive(g.key)}
                  className={`w-full px-2 py-1.5 rounded-md text-left text-[12.5px] transition-colors ${
                    isActive
                      ? "bg-brand-soft text-brand font-medium"
                      : "text-text-soft hover:bg-bg"
                  }`}
                >
                  {g.label}
                </button>
              );
            })}
          </nav>
          <div className="flex-1 flex flex-col min-h-0">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border-soft">
              <h2 className="text-[14px] font-semibold">
                {settingsTabs.find((t) => t.key === active)?.label}
              </h2>
              <button
                onClick={() => setOpen(false)}
                className="w-7 h-7 grid place-items-center rounded text-text-mute hover:bg-bg hover:text-text text-lg leading-none"
                aria-label="关闭"
              >
                ×
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              <SettingsBody active={active} />
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}

/** 与 apps/api/src/modules/settings/dto.ts 的 class-validator 约束保持一致 */
const AUTO_SAVE_RANGE = { min: 1, max: 10 } as const;

function SettingsBody({ active }: { active: SettingsTab }) {
  const [data, setData] = useState<UserSettingsDTO | null>(null);
  const [saving, setSaving] = useState(false);
  // 加载错误会替换整块内容，保存错误只能出现在状态栏——
  // 共用一个 state 会让一次保存失败把 5 个 Tab 全部换成一行红字且无出口
  const [loadError, setLoadError] = useState<string | null>(null);
  // 保存结果绑定到发起它的那个 Tab，切走之后不再残留
  const [saveState, setSaveState] = useState<{
    tab: SettingsTab;
    error: string | null;
    savedAt: number | null;
  } | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await apiSettings.get();
        if (alive) setData(r);
      } catch (e) {
        if (alive) setLoadError(formatApiError(e, { fallback: "设置加载失败" }));
      }
    })();
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  useEffect(() => {
    if (!saveState?.savedAt) return;
    const id = setTimeout(() => setSaveState(null), 3000);
    return () => clearTimeout(id);
  }, [saveState]);

  const update = async (patch: Parameters<typeof apiSettings.update>[0]) => {
    setSaving(true);
    setSaveState(null);
    try {
      const r = await apiSettings.update(patch);
      setData(r);
      setSaveState({ tab: active, error: null, savedAt: Date.now() });
    } catch (e) {
      setSaveState({
        tab: active,
        error: formatApiError(e, { fallback: "保存失败，请重试" }),
        savedAt: null,
      });
    } finally {
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <div className="p-5 space-y-3">
        <div className="text-[12.5px] text-danger">{loadError}</div>
        <button
          onClick={() => {
            setLoadError(null);
            setReloadTick((t) => t + 1);
          }}
          className="px-3 h-8 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong"
        >
          重新加载
        </button>
      </div>
    );
  }
  if (!data) {
    return <div className="p-5 text-[12.5px] text-text-mute">加载中…</div>;
  }

  const status = saveState?.tab === active ? saveState : null;

  return (
    <div className="p-5 space-y-4">
      {active === "writing" && (
        <>
          <SettingRow
            label="自动保存间隔"
            note="停止输入这么久之后自动保存正文。写作页会实时读取这里的设置。"
          >
            <NumberSetting
              key={`autosave-${data.autoSaveInterval}`}
              value={data.autoSaveInterval}
              min={AUTO_SAVE_RANGE.min}
              max={AUTO_SAVE_RANGE.max}
              unit="秒"
              width="w-[100px]"
              onCommit={(v) => void update({ autoSaveInterval: v })}
            />
          </SettingRow>
          <SettingRow
            label="AI 参考的前文"
            note="AI 续写 / 改写时，往前带多少章的摘要作为前情。带得越多越连贯，但每次调用的成本也越高。选「全部」会从当前章一路带到第 1 章；长篇受上下文预算限制，实际会优先保留离当前章最近的那些章。"
          >
            <PrevChaptersSetting
              key={`prevch-${data.contextPrevChapters}`}
              value={data.contextPrevChapters}
              disabled={saving}
              onCommit={(v) => void update({ contextPrevChapters: v })}
            />
          </SettingRow>
          <SettingRow
            label="AI 创意度"
            note="在各任务的基准温度上叠加一个偏移。往右更敢想、更容易出意外的写法，往左更稳更可控。只影响创作类任务（续写 / 改写 / 润色 / 灵感 / 建书 / 工作台工具）；体检、摘要、一致性这些要求准确的任务始终用低温，不受这里影响。"
          >
            <CreativitySetting
              value={data.aiTemperatureOffset}
              disabled={saving}
              onCommit={(v) => void update({ aiTemperatureOffset: v })}
            />
          </SettingRow>
          <SettingRow
            label="采样参数"
            note="留空 / 0 表示不下发该参数，用模型自己的默认值。top_p 与创意度同时调容易互相打架，一般只调其一。重复惩罚调高能减少「他看着他，他也看着他」这类复读，但过高会让用词变生硬；这两项只作用于续写 / 改写 / 润色这类纯文本任务。"
          >
            <AdvancedSampling
              topP={data.aiTopP}
              frequencyPenalty={data.aiFrequencyPenalty}
              presencePenalty={data.aiPresencePenalty}
              disabled={saving}
              onCommit={(patch) => void update(patch)}
            />
          </SettingRow>
          <SettingRow
            label="字数计数规则"
            note={
              data.wordCountMode === "char"
                ? "按所有非空白字符计数（含标点），与多数网文平台投稿 / 稿费的统计口径一致。切换后全部章节会立即按新口径重算。"
                : "中日韩按字、英文按词，标点不计，与 Word 的「字数」一致。切换后全部章节会立即按新口径重算。"
            }
          >
            <div className="flex gap-1">
              {(
                [
                  ["cjk_strict", "中文严格"],
                  ["char", "含标点"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  onClick={() => {
                    if (data.wordCountMode === v) return;
                    setLiveWordCountMode(v);
                    void update({ wordCountMode: v });
                  }}
                  disabled={saving}
                  className={
                    "px-2.5 h-7 rounded-md text-[12px] border disabled:opacity-50 " +
                    (data.wordCountMode === v
                      ? "bg-brand-soft text-brand border-brand/40"
                      : "bg-bg text-text-soft border-border-soft hover:text-text")
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          </SettingRow>
        </>
      )}

      {active === "shortcut" && <ShortcutSettings />}

      {active === "appearance" && (
        <>
          <SettingRow label="主题模式">
            <ThemeToggle />
          </SettingRow>
          <p className="text-[11.5px] text-text-mute">
            （切换会立即生效,并同步到当前账号的所有设备）
          </p>
        </>
      )}

      {active === "usage" && <UsagePanel />}

      {active === "data" && (
        <div className="space-y-3">
          <SettingRow label="全量备份">
            <button
              onClick={() => window.location.assign(`${apiBase()}/backup/export`)}
              className="px-3 h-8 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong"
            >
              下载 JSON 备份
            </button>
          </SettingRow>
          <p className="text-[11.5px] text-text-mute leading-relaxed">
            包含全部作品、章节正文、场景、人物、世界观、伏笔、灵感与素材。
            单本书的阅读格式导出（TXT/EPUB/PDF）请用 TopBar「导出」。
          </p>
          <SettingRow label="从备份恢复">
            <BackupImport />
          </SettingRow>
        </div>
      )}

      <div className="pt-2 text-[11.5px] text-text-mute min-h-[20px]">
        {saving ? (
          "保存中…"
        ) : status?.error ? (
          <span className="text-danger">{status.error}</span>
        ) : status?.savedAt ? (
          <span className="text-success">
            已保存 · {new Date(status.savedAt).toLocaleTimeString("zh-CN")}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function SettingRow({
  label,
  note,
  children,
}: {
  label: string;
  /** 说明文字，渲染在控件下方（与控件左对齐） */
  note?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-3 shrink-0">
        <span className="w-[140px] shrink-0 text-[12.5px] text-text-soft">
          {label}
        </span>
        <div className="flex items-center gap-2 flex-wrap">{children}</div>
      </div>
      {note && (
        <div className="ml-[152px] mt-1 text-[11px] text-text-mute leading-relaxed">
          {note}
        </div>
      )}
    </div>
  );
}

/** 创意度档位：存的是温度偏移，展示成人话。 */
const CREATIVITY_LEVELS = [
  { value: -0.2, label: "严谨", hint: "少放飞，贴着设定写" },
  { value: 0, label: "默认", hint: "各任务用自己的基准温度" },
  { value: 0.2, label: "放开", hint: "更敢用意外的写法" },
  { value: 0.35, label: "大胆", hint: "想象力优先，偶尔会跑偏" },
] as const;

function CreativitySetting({
  value,
  disabled,
  onCommit,
}: {
  value: number;
  disabled: boolean;
  onCommit: (v: number) => void;
}) {
  // 浮点数直接相等比较不可靠，取最接近的一档高亮
  const nearest = CREATIVITY_LEVELS.reduce((best, cur) =>
    Math.abs(cur.value - value) < Math.abs(best.value - value) ? cur : best,
  );
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <div className="inline-flex items-center rounded-md border border-border bg-bg p-0.5 text-[11.5px]">
        {CREATIVITY_LEVELS.map((lv) => (
          <button
            key={lv.value}
            type="button"
            disabled={disabled}
            onClick={() => onCommit(lv.value)}
            title={lv.hint}
            className={`px-2.5 py-0.5 rounded-[5px] transition-colors disabled:opacity-50 ${
              nearest.value === lv.value
                ? "bg-brand text-white"
                : "text-text-mute hover:text-text"
            }`}
          >
            {lv.label}
          </button>
        ))}
      </div>
      <span className="text-[11px] text-text-mute">
        温度偏移 {value > 0 ? `+${value}` : value}
      </span>
    </div>
  );
}

/** top_p / 两个 penalty。空字符串 = 不下发。 */
function AdvancedSampling({
  topP,
  frequencyPenalty,
  presencePenalty,
  disabled,
  onCommit,
}: {
  topP: number | null;
  frequencyPenalty: number;
  presencePenalty: number;
  disabled: boolean;
  onCommit: (patch: {
    aiTopP?: number | null;
    aiFrequencyPenalty?: number;
    aiPresencePenalty?: number;
  }) => void;
}) {
  return (
    <div className="flex items-center gap-3 flex-wrap">
      <FloatField
        label="top_p"
        value={topP}
        min={0.1}
        max={1}
        nullable
        disabled={disabled}
        onCommit={(v) => onCommit({ aiTopP: v })}
      />
      <FloatField
        label="重复惩罚"
        value={frequencyPenalty}
        min={0}
        max={2}
        disabled={disabled}
        onCommit={(v) => onCommit({ aiFrequencyPenalty: v ?? 0 })}
      />
      <FloatField
        label="新鲜度惩罚"
        value={presencePenalty}
        min={0}
        max={2}
        disabled={disabled}
        onCommit={(v) => onCommit({ aiPresencePenalty: v ?? 0 })}
      />
    </div>
  );
}

/**
 * 小数输入。空串在 nullable 时提交 null（= 不下发该参数），
 * 否则回滚——否则用户清空后会静默变成 0，语义完全不同。
 */
function FloatField({
  label,
  value,
  min,
  max,
  nullable,
  disabled,
  onCommit,
}: {
  label: string;
  value: number | null;
  min: number;
  max: number;
  nullable?: boolean;
  disabled: boolean;
  onCommit: (v: number | null) => void;
}) {
  const [draft, setDraft] = useState(value == null ? "" : String(value));
  const [bad, setBad] = useState(false);

  useEffect(() => {
    setDraft(value == null ? "" : String(value));
    setBad(false);
  }, [value]);

  const commit = () => {
    const t = draft.trim();
    if (t === "") {
      if (nullable) {
        setBad(false);
        if (value !== null) onCommit(null);
      } else {
        setBad(true);
        setDraft(value == null ? "" : String(value));
      }
      return;
    }
    const v = Number(t);
    if (!Number.isFinite(v) || v < min || v > max) {
      setBad(true);
      setDraft(value == null ? "" : String(value));
      return;
    }
    setBad(false);
    if (v !== value) onCommit(v);
  };

  return (
    <label className="inline-flex items-center gap-1.5">
      <span className="text-[11.5px] text-text-mute">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        disabled={disabled}
        value={draft}
        placeholder={nullable ? "默认" : "0"}
        onChange={(e) => {
          setDraft(e.target.value);
          setBad(false);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        title={`${min} ~ ${max}${nullable ? "，留空 = 不下发" : ""}`}
        className={`w-[72px] px-2 py-1 rounded border bg-panel text-[12.5px] disabled:opacity-50 ${
          bad ? "border-danger" : "border-border"
        }`}
      />
    </label>
  );
}

/**
 * 「AI 参考的前文」：后端用一个整数表达两种语义（-1 = 全部，>=0 = 具体章数），
 * 直接摆一个允许填 -1 的数字框没人看得懂，所以拆成「指定章数 / 全部」两档 + 数字输入。
 */
function PrevChaptersSetting({
  value,
  disabled,
  onCommit,
}: {
  value: number;
  disabled: boolean;
  onCommit: (v: number) => void;
}) {
  const isAll = value < 0;
  const btn = (activeState: boolean) =>
    `px-2.5 h-7 rounded-md text-[11.5px] border transition-colors disabled:opacity-50 ${
      activeState
        ? "bg-brand text-white border-brand"
        : "bg-bg text-text-soft border-border-soft hover:text-text"
    }`;

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          // 从「全部」切回来时给一个可用的默认值，而不是 -1 原样带过去
          if (isAll) onCommit(3);
        }}
        className={btn(!isAll)}
      >
        指定章数
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (!isAll) onCommit(-1);
        }}
        className={btn(isAll)}
      >
        全部前文
      </button>
      {isAll ? (
        <span className="text-[12px] text-text-mute">
          从当前章一路带到第 1 章
        </span>
      ) : (
        <NumberSetting
          value={value}
          min={0}
          max={100}
          unit="章"
          width="w-[90px]"
          onCommit={onCommit}
        />
      )}
    </>
  );
}

/**
 * 受控数字输入。
 * 失焦时先在前端按后端同款区间校验：越界 / 清空都回滚成原值并给出提示，
 * 而不是把非法值发出去再让整个面板挂掉，或者静默什么都不做。
 *
 * 调用方用 key={value} 让保存成功后的新值重建组件，省掉一次 prop→state 同步。
 */
function NumberSetting({
  value,
  min,
  max,
  unit,
  width,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  unit: string;
  width: string;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  const [hint, setHint] = useState<string | null>(null);

  const commit = () => {
    const v = Number(draft);
    if (!Number.isInteger(v) || v < min || v > max) {
      setHint(`请填 ${min}-${max} 之间的整数`);
      setDraft(String(value));
      return;
    }
    setHint(null);
    if (v !== value) onCommit(v);
  };

  return (
    <>
      <input
        type="number"
        min={min}
        max={max}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setHint(null);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className={`${width} px-2.5 py-1 rounded border bg-panel text-[12.5px] ${
          hint ? "border-danger" : "border-border"
        }`}
      />
      <span className="text-[12px] text-text-mute">{unit}</span>
      {hint && <span className="text-[11px] text-danger">{hint}</span>}
    </>
  );
}

/**
 * 主题切换按钮组(浅色 / 深色)。
 * 通过 useTheme() 立即应用 <html data-theme>;同步 PATCH /settings 持久化。
 */
function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  return (
    <div className="flex items-center gap-2">
      {(["light", "dark"] as const).map((mode) => {
        const activeMode = theme === mode;
        return (
          <button
            key={mode}
            onClick={() => void setTheme(mode)}
            className={`px-3 py-1 rounded text-[12px] transition-colors ${
              activeMode
                ? "bg-brand text-white"
                : "bg-bg text-text-soft hover:text-text"
            }`}
          >
            {mode === "light" ? "浅色" : "深色"}
          </button>
        );
      })}
    </div>
  );
}

/**
 * §10.5 / M6.3 使用情况面板。
 *
 * 数据来源：GET /quota/usage（apiQuota.usage）。
 *
 * 限额只在 saas 模式生效（后端 assertCanCall 在单机模式直接放行），
 * 所以单机模式下这里只做用量统计：不画进度条、不上告警配色、不提"上限"。
 * 否则会出现"今日 AI 调用 70 / 60"这种既超限又永远拦不住的数字。
 * 进度条配色（仅 saas）：< 70% bg-success / 70-90% bg-warn / >= 90% bg-danger
 */
function UsagePanel() {
  const [data, setData] = useState<QuotaUsageResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await apiQuota.usage();
        if (alive) setData(r);
      } catch (e) {
        if (alive) setError(formatApiError(e, { fallback: "用量加载失败" }));
      }
    })();
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  if (error) {
    return (
      <div className="space-y-3">
        <div className="text-[12.5px] text-danger">{error}</div>
        <button
          onClick={() => {
            setError(null);
            setReloadTick((t) => t + 1);
          }}
          className="px-3 h-8 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong"
        >
          重新加载
        </button>
      </div>
    );
  }
  if (!data) {
    return <div className="text-[12.5px] text-text-mute">加载中…</div>;
  }

  // 由后端给出而不是从 mode 推断：限额是否执行是服务端的事实，
  // 前端推断会在 auth 尚未就绪时短暂判错
  const enforced = data.enforced;
  const planLabel: Record<typeof data.plan, string> = {
    free: "免费版 Free",
    pro: "专业版 Pro",
    team: "旗舰版 Max",
  };
  const monthCostUsd = (data.month.costMicroUsd.used / 1_000_000).toFixed(3);
  const monthLimitUsd = (data.month.costMicroUsd.limit / 1_000_000).toFixed(0);

  const categoryLabel: Record<string, string> = {
    onboarding: "启动生成 (onboarding)",
    analysis: "全本 / 单章分析 (analysis)",
    polish: "润色 (polish)",
    infer: "续写 / 改写 / 灵感 (infer)",
    tools: "工具集 (tools)",
    other: "其他",
  };

  return (
    <div className="space-y-4">
      {/* Plan 卡片 */}
      <div className="px-4 py-3 rounded-lg bg-bg border border-border-soft flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium flex items-center gap-2 flex-wrap">
            <span>{enforced ? planLabel[data.plan] : "单机模式 · 不限额"}</span>
            {enforced && data.plan !== "free" && (
              <span className="text-[11px] font-normal px-2 py-0.5 rounded-full bg-brand-soft text-brand">
                {data.planExpiresAt
                  ? `有效期至 ${data.planExpiresAt.slice(0, 10)}（剩余 ${Math.max(0, Math.ceil((new Date(data.planExpiresAt).getTime() - Date.now()) / 86_400_000))} 天）`
                  : "永久有效"}
              </span>
            )}
          </div>
          <div className="text-[11.5px] text-text-mute mt-0.5">
            周期：今日（{data.asOfDay}） · 本月（{data.asOfMonth}）· 时区 UTC+8
          </div>
        </div>
        {enforced && (
          <Link
            href="/pricing"
            className="text-[11.5px] px-3 py-1.5 rounded-lg bg-brand text-white hover:opacity-90 font-medium shrink-0 transition-opacity"
          >
            {data.plan === "free" ? "升级 Pro" : "续费 / 升级"}
          </Link>
        )}
      </div>

      {/* 今日总额 */}
      <Section title="今日 AI 调用">
        <UsageBar
          label="总调用数"
          used={data.today.aiCalls.used}
          limit={data.today.aiCalls.limit}
          unit="次"
          enforced={enforced}
        />
      </Section>

      {/* 今日按 category */}
      <Section title="按类别（今日）">
        <div className="space-y-2">
          {(Object.entries(data.today.byCategory) as Array<
            [string, { used: number; limit: number } | undefined]
          >)
            .filter(([, v]) => !!v)
            .map(([cat, v]) => (
              <UsageBar
                key={cat}
                label={categoryLabel[cat] ?? cat}
                used={v!.used}
                limit={v!.limit}
                unit="次"
                enforced={enforced}
              />
            ))}
        </div>
      </Section>

      {/* 本月成本 */}
      <Section title="本月 AI 成本">
        <UsageBar
          label="累计花费"
          used={data.month.costMicroUsd.used}
          limit={data.month.costMicroUsd.limit}
          unit=""
          enforced={enforced}
          renderUsed={() => `$${monthCostUsd}`}
          renderValue={() => `$${monthCostUsd} / $${monthLimitUsd}`}
        />
      </Section>

      {enforced ? (
        <p className="text-[11.5px] text-text-mute leading-relaxed">
          配额按 UTC+8 自然日 / 自然月重置。失败 / 取消的任务不计入。
          {data.plan === "free"
            ? " 免费版一次启动一本完整短篇约消耗 onboarding 5 次 + chapter_check 若干，足以体验完整流程。"
            : ""}
        </p>
      ) : (
        <p className="text-[11.5px] text-text-mute leading-relaxed">
          单机模式不限制 AI 调用次数，以上仅为用量统计（按 UTC+8 自然日 / 自然月归档，
          失败与取消的任务不计入）。
        </p>
      )}
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="text-[12px] font-medium text-text-soft mb-2">{title}</div>
      {children}
    </div>
  );
}

/**
 * 单条使用进度条。
 * - enforced=false（单机模式）或 limit=-1（无限）：只显示已用量，不画进度条
 * - 颜色随 used/limit 比例切档：< 70% 绿 / 70-90% 黄 / >= 90% 红
 */
function UsageBar({
  label,
  used,
  limit,
  unit,
  enforced = true,
  renderUsed,
  renderValue,
}: {
  label: string;
  used: number;
  limit: number;
  unit: string;
  enforced?: boolean;
  /** 无限额时的展示（不带上限），例如成本要格式化成 $x.xxx */
  renderUsed?: () => string;
  /** 有限额时的展示（带上限） */
  renderValue?: () => string;
}) {
  const unlimited = !enforced || limit === -1;
  const ratio = limit <= 0 ? 0 : Math.min(used / limit, 1);
  const pct = Math.round(ratio * 100);
  const color =
    ratio >= 0.9 ? "bg-danger" : ratio >= 0.7 ? "bg-warn" : "bg-success";
  return (
    <div>
      <div className="flex items-center justify-between text-[12px] mb-1">
        <span className="text-text-soft">{label}</span>
        <span className="text-text-mute tabular-nums">
          {unlimited
            ? (renderUsed?.() ?? `${used}${unit}`)
            : renderValue
              ? renderValue()
              : `${used} / ${limit}${unit}`}
        </span>
      </div>
      {!unlimited && limit > 0 && (
        <div className="h-1.5 rounded-full bg-bg overflow-hidden">
          <div
            className={`h-full ${color} transition-all`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * 帮助菜单
 *
 * 3 个动作：
 *   - shortcuts → 打开"快捷键速查"内置 modal
 *   - feedback  → mailto 反馈邮箱(NEXT_PUBLIC_FEEDBACK_EMAIL,缺省走 issue 页)
 *   - about     → 打开"关于"内置 modal(版本号 / 仓库)
 */
const FEEDBACK_EMAIL =
  process.env.NEXT_PUBLIC_FEEDBACK_EMAIL ?? "feedback@ai-novel.local";
const REPO_URL =
  process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com/ai-novel/studio";

export function HelpMenu() {
  const [open, setOpen] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const ref = useDismissable(open, () => setOpen(false));

  const onAction = (key: string) => {
    setOpen(false);
    switch (key) {
      case "shortcuts":
        setShowShortcuts(true);
        break;
      case "feedback": {
        const subject = encodeURIComponent("AI 小说工坊 - 反馈与建议");
        const body = encodeURIComponent(
          `\n\n---\n版本:v${process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"}\nUA:${navigator.userAgent}`,
        );
        window.location.href = `mailto:${FEEDBACK_EMAIL}?subject=${subject}&body=${body}`;
        break;
      }
      case "about":
        setShowAbout(true);
        break;
    }
  };

  const items: { key: string; label: string; desc?: string }[] = [
    { key: "shortcuts", label: "快捷键速查", desc: "⌘K 调起命令面板" },
    { key: "feedback", label: "反馈与建议", desc: "邮件给我们" },
    {
      key: "about",
      label: "关于",
      desc: `v${process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"}`,
    },
  ];

  return (
    <>
      <div ref={ref} className="relative">
        <button
          onClick={() => setOpen((v) => !v)}
          aria-label="帮助"
          aria-haspopup="menu"
          aria-expanded={open}
          className={`w-8 h-8 grid place-items-center rounded-md transition-colors ${
            open ? "bg-bg text-text" : "text-text-soft hover:bg-bg"
          }`}
        >
          <IconHelp width={16} height={16} />
        </button>
        {open && (
          <div className="absolute right-0 top-full mt-1 w-[220px] bg-panel border border-border rounded-lg shadow-lg z-50 py-1">
            {items.map((it) => (
              <button
                key={it.key}
                onClick={() => onAction(it.key)}
                className="w-full px-3 py-1.5 text-left hover:bg-bg flex items-center gap-2"
              >
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] text-text">{it.label}</div>
                  {it.desc && (
                    <div className="text-[11px] text-text-mute truncate">
                      {it.desc}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
      {showShortcuts && (
        <ShortcutsDialog onClose={() => setShowShortcuts(false)} />
      )}
      {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
    </>
  );
}

/**
 * 快捷键速查 modal
 * 列出当前真实生效的全局 / 写作页快捷键(与代码里 useEffect 监听一致)
 */
function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  useEscapeClose(true, onClose);
  // 读当前绑定：用户在「设置 → 快捷键」改过的，这里同步显示
  const palette = useShortcutBinding("palette");
  const focus = useShortcutBinding("focusMode");
  const save = useShortcutBinding("save");
  const cont = useShortcutBinding("aiContinue");
  const groups: { title: string; rows: { keys: string[]; desc: string }[] }[] = [
    {
      title: "全局",
      rows: [
        { keys: comboKeys(palette), desc: "唤起命令面板：搜作品 / 章节正文 / 角色 / 设定" },
        { keys: ["esc"], desc: "关闭弹窗 / 下拉 / 命令面板" },
      ],
    },
    {
      title: "写作页",
      rows: [
        { keys: comboKeys(focus), desc: "切换专注模式" },
        { keys: comboKeys(save), desc: "立即保存当前章节（正文本来也会自动保存）" },
        { keys: comboKeys(cont), desc: "AI 续写一段（从光标处）" },
        { keys: comboKeys("mod+b"), desc: "加粗" },
        { keys: comboKeys("mod+i"), desc: "斜体" },
        { keys: comboKeys("mod+z"), desc: "撤销" },
        { keys: comboKeys("mod+shift+z"), desc: "重做" },
      ],
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[480px] max-w-[92vw] bg-panel rounded-2xl shadow-xl ring-1 ring-black/5 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-4 pb-3 border-b border-border-soft">
          <h2 className="text-[15px] font-semibold">快捷键速查</h2>
          <p className="text-[12px] text-text-mute mt-0.5">
            可在「设置 → 快捷键」修改前四项
          </p>
        </div>
        <div className="px-5 py-4 space-y-4 max-h-[60vh] overflow-y-auto">
          {groups.map((g) => (
            <div key={g.title}>
              <div className="text-[11px] uppercase tracking-wide text-text-mute mb-1.5">
                {g.title}
              </div>
              <div className="space-y-1">
                {g.rows.map((r, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between py-1"
                  >
                    <span className="text-[12.5px] text-text">{r.desc}</span>
                    <span className="flex items-center gap-1">
                      {r.keys.map((k, j) => (
                        <kbd
                          key={j}
                          className="px-1.5 py-0.5 text-[11px] bg-bg border border-border rounded text-text-soft min-w-[20px] text-center"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="px-5 py-3 border-t border-border-soft flex justify-end">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-[12.5px] rounded-md hover:bg-bg"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

/** 关于 modal */
function AboutDialog({ onClose }: { onClose: () => void }) {
  useEscapeClose(true, onClose);
  const version = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[420px] max-w-[92vw] bg-panel rounded-2xl shadow-xl ring-1 ring-black/5 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 text-center border-b border-border-soft">
          <div className="w-14 h-14 rounded-2xl mx-auto bg-gradient-to-br from-brand-soft to-brand-50 grid place-items-center mb-3">
            <IconSparkle width={26} height={26} className="text-brand" />
          </div>
          <h2 className="text-[16px] font-semibold">AI 小说工坊</h2>
          <div className="text-[12px] text-text-mute mt-1">
            v{version} · 个人创作 IDE
          </div>
        </div>
        <div className="px-6 py-4 text-[12.5px] text-text-soft leading-relaxed space-y-2">
          <p>面向网络小说作者的 AI 辅助创作工具:故事内核、章节大纲、续写、润色、一致性体检、导出全打通。</p>
          <p className="text-text-mute">单机模式默认无登录、本地数据库、零云依赖。</p>
        </div>
        <div className="px-6 py-3 border-t border-border-soft flex items-center justify-between">
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener"
            className="text-[12px] text-brand hover:underline"
          >
            查看仓库 →
          </a>
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-[12.5px] rounded-md hover:bg-bg"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 用户菜单
 *
 * 单机模式（mode=single）：
 *   - 上半信息卡读 /auth/me，显示"本地作者 / —— / 单机版"
 *   - 菜单仅保留"个人主页"灰禁 + "数据备份" + "关于"
 *   - 不显示"退出登录 / 切换账号"
 *
 * SaaS 模式（mode=saas，M6 接通）：
 *   - 完整 5 项菜单
 */
export function UserMenu() {
  const [open, setOpen] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showBindings, setShowBindings] = useState(false);
  const [bindNotice, setBindNotice] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const ref = useDismissable(open, () => setOpen(false));
  // M6.4：从 AuthContext 拿用户态 + logout，避免每个 UserMenu 单独再请求 /me
  const { user: me, logout } = useAuth();

  // 从 OAuth 绑定回调回来时自动打开绑定弹窗并展示结果，顺手清掉 URL 参数
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const status = url.searchParams.get("oauth_bind");
    if (!status) return;
    const provider = url.searchParams.get("provider");
    const name = provider === "google" ? "Google" : provider === "github" ? "GitHub" : "第三方账号";
    if (status === "ok") {
      setBindNotice({ tone: "ok", text: `已成功绑定 ${name}，下次可直接一键登录` });
    } else if (status === "taken") {
      setBindNotice({ tone: "error", text: `该 ${name} 账号已绑定在其他用户下` });
    } else if (status === "disabled") {
      setBindNotice({ tone: "error", text: `${name} 登录暂未启用` });
    } else {
      setBindNotice({ tone: "error", text: `绑定 ${name} 失败或已取消，请重试` });
    }
    setShowBindings(true);
    url.searchParams.delete("oauth_bind");
    url.searchParams.delete("provider");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  }, []);

  const initial = (me?.name?.[0] ?? "本").toUpperCase();
  const isSingle = me?.mode === "single";

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={`w-8 h-8 rounded-full bg-gradient-to-br from-pink-300 to-purple-400 ring-2 transition-colors grid place-items-center text-white text-[13px] font-semibold ${
          open ? "ring-brand" : "ring-white"
        }`}
        aria-label="用户菜单"
      >
        {initial}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 w-[260px] bg-panel border border-border rounded-lg shadow-lg z-50">
          <div className="px-4 py-3 border-b border-border-soft flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-full bg-gradient-to-br from-pink-300 to-purple-400 shrink-0 grid place-items-center text-white text-[14px] font-semibold">
              {initial}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[13px] font-medium text-text truncate">
                {me?.name ?? "本地作者"}
              </div>
              <div className="text-[11.5px] text-text-mute truncate">
                {me?.email ?? "单机模式"}
              </div>
              <span
                className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] ${
                  isSingle
                    ? "bg-bg text-text-soft"
                    : "bg-brand-soft text-brand"
                }`}
              >
                {isSingle ? "单机版" : me?.mode === "saas" ? "云端版" : "—"}
              </span>
            </div>
            {!isSingle && me?.plan && (
              <div className="mt-2 pt-2 border-t border-border-soft flex items-center justify-between gap-2 text-[11.5px]">
                <span className="text-text-soft font-medium">
                  {me.plan === "pro"
                    ? "Pro 专业版"
                    : me.plan === "team"
                      ? "Max 旗舰版"
                      : "Free 免费版"}
                </span>
                <span className="text-text-mute">
                  {me.plan === "free"
                    ? "基础配额"
                    : me.planExpiresAt
                      ? `至 ${me.planExpiresAt.slice(0, 10)}（剩 ${Math.max(0, Math.ceil((new Date(me.planExpiresAt).getTime() - Date.now()) / 86_400_000))} 天）`
                      : "永久有效"}
                </span>
              </div>
            )}
          </div>
          <div className="py-1">
            {!isSingle && (
              <UserMenuItem
                label="会员与订阅"
                hint={me?.plan && me.plan !== "free" ? "续费 / 升级" : "升级 Pro"}
                onClick={() => {
                  setOpen(false);
                  window.location.assign("/pricing");
                }}
              />
            )}
            {!isSingle && (
              <UserMenuItem
                label="第三方登录绑定"
                hint="Google / GitHub"
                onClick={() => {
                  setOpen(false);
                  setBindNotice(null);
                  setShowBindings(true);
                }}
              />
            )}
            <UserMenuItem
              label="数据备份"
              hint="下载 JSON"
              onClick={() => {
                setOpen(false);
                window.location.assign(`${apiBase()}/backup/export`);
              }}
            />
            <UserMenuItem
              label="关于 AI 小说工坊"
              hint={`v${process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"}`}
              onClick={() => {
                setOpen(false);
                setShowAbout(true);
              }}
            />
            {!isSingle && (
              <UserMenuItem
                label="退出登录"
                danger
                onClick={() => {
                  setOpen(false);
                  void logout();
                }}
              />
            )}
          </div>
        </div>
      )}
      {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
      {showBindings && (
        <AccountBindingsDialog
          initialNotice={bindNotice}
          onClose={() => {
            setShowBindings(false);
            setBindNotice(null);
          }}
        />
      )}
    </div>
  );
}

function AccountBindingsDialog({
  initialNotice,
  onClose,
}: {
  initialNotice: { tone: "ok" | "error"; text: string } | null;
  onClose: () => void;
}) {
  useEscapeClose(true, onClose);
  const [loading, setLoading] = useState(true);
  const [accounts, setAccounts] = useState<Array<{ provider: string; createdAt: string }>>([]);
  const [hasPassword, setHasPassword] = useState(true);
  const [enabledProviders, setEnabledProviders] = useState<Array<"google" | "github">>([
    "google",
    "github",
  ]);
  const [busy, setBusy] = useState<"google" | "github" | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(
    initialNotice,
  );

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiAuth.oauthAccounts();
      setAccounts(res.accounts);
      setHasPassword(res.hasPassword);
      setEnabledProviders(res.enabledProviders);
    } catch (e) {
      setNotice({
        tone: "error",
        text: formatApiError(e, { fallback: "加载绑定状态失败" }),
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const startBind = (provider: "google" | "github") => {
    setBusy(provider);
    const next =
      typeof window !== "undefined"
        ? window.location.pathname + window.location.search
        : "/";
    const u = new URL(
      `${apiBase().replace(/\/$/, "")}/auth/oauth/bind/${provider}`,
      window.location.origin,
    );
    u.searchParams.set("next", next);
    window.location.assign(u.toString());
  };

  const handleUnbind = async (provider: "google" | "github") => {
    setBusy(provider);
    setNotice(null);
    try {
      await apiAuth.unbindOAuth(provider);
      setNotice({
        tone: "ok",
        text: `已解绑 ${provider === "google" ? "Google" : "GitHub"}`,
      });
      await load();
    } catch (e) {
      setNotice({
        tone: "error",
        text: formatApiError(e, { fallback: "解绑失败" }),
      });
    } finally {
      setBusy(null);
    }
  };

  const rows: Array<{
    key: "google" | "github";
    label: string;
    icon: React.ReactNode;
  }> = [
    { key: "google", label: "Google", icon: <IconGoogle width={16} height={16} /> },
    { key: "github", label: "GitHub", icon: <IconGithub width={16} height={16} /> },
  ];

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-black/30 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[420px] max-w-full bg-panel border border-border rounded-xl shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border-soft flex items-center justify-between">
          <div className="text-[14px] font-semibold text-text">第三方登录绑定</div>
          <button
            type="button"
            onClick={onClose}
            className="text-text-mute hover:text-text text-[18px] leading-none"
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <div className="p-5 space-y-3">
          <p className="text-[12px] text-text-mute leading-relaxed">
            绑定后可用 Google 或 GitHub 一键登录当前账号，所有作品和创作记录保持不变。
          </p>

          {notice && (
            <div
              className={`px-3 py-2 rounded-lg text-[12px] border ${
                notice.tone === "ok"
                  ? "bg-success/10 border-success/30 text-success"
                  : "bg-danger/10 border-danger/30 text-danger"
              }`}
            >
              {notice.text}
            </div>
          )}

          {loading ? (
            <div className="py-6 text-center text-[12.5px] text-text-mute">
              加载中…
            </div>
          ) : (
            <div className="space-y-2">
              {rows.map((r) => {
                const bound = accounts.find((a) => a.provider === r.key);
                const enabled = enabledProviders.includes(r.key);
                const cannotUnbind = !hasPassword && accounts.length <= 1;
                return (
                  <div
                    key={r.key}
                    className="flex items-center gap-3 px-3.5 py-2.5 rounded-lg border border-border bg-bg/40"
                  >
                    <span className="w-8 h-8 rounded-lg bg-panel border border-border-soft grid place-items-center shrink-0">
                      {r.icon}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13px] font-medium text-text">
                        {r.label}
                      </div>
                      <div className="text-[11px] text-text-mute">
                        {bound
                          ? "已绑定"
                          : enabled
                            ? "未绑定"
                            : "服务器暂未启用"}
                      </div>
                    </div>
                    {bound ? (
                      <button
                        type="button"
                        disabled={busy !== null || cannotUnbind}
                        title={
                          cannotUnbind
                            ? "这是你唯一的登录方式，请先绑定其他方式后再解绑"
                            : undefined
                        }
                        onClick={() => void handleUnbind(r.key)}
                        className="px-3 h-7 rounded-md border border-border text-[12px] text-text-soft hover:text-danger hover:border-danger disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                      >
                        {busy === r.key ? "处理中…" : "解绑"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy !== null || !enabled}
                        onClick={() => startBind(r.key)}
                        className="px-3 h-7 rounded-md bg-brand hover:bg-brand-strong text-white text-[12px] font-medium disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                      >
                        {busy === r.key ? "跳转中…" : "去绑定"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function UserMenuItem({
  label,
  hint,
  danger,
  onClick,
}: {
  label: string;
  hint?: string;
  danger?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full px-4 py-1.5 text-left hover:bg-bg text-[12.5px] flex items-center gap-2 ${
        danger ? "text-danger" : "text-text"
      }`}
    >
      <span className="flex-1">{label}</span>
      {hint && <span className="text-[11px] text-text-mute">{hint}</span>}
    </button>
  );
}

/**
 * 导出文件只保留 30 分钟。几个月前的「导出完成」通知还写着「链接 30 分钟内有效」，
 * 点了去下载一个早已清理的文件——这里按通知时间判断，过期就如实说、不再去下载。
 */
const EXPORT_LINK_TTL_MS = 30 * 60 * 1000;
function exportLinkExpired(n: { link: string | null; createdAt: string }): boolean {
  if (!n.link || !/\/exports\/[^/]+\/download/.test(n.link)) return false;
  return Date.now() - new Date(n.createdAt).getTime() > EXPORT_LINK_TTL_MS;
}
