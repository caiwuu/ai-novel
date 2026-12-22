"use client";

import { WorldTimeline } from "@/components/WorldTimeline";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { SubNavHint } from "@/components/SubNav";
import { IconPlus, IconGlobe, IconLightning } from "@/components/icons";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToolsHost } from "@/components/tools/ToolsHost";
import {
  apiIssues,
  apiReports,
  apiWorldEntries,
  type AnalysisReportDTO,
  type ConsistencyIssueDTO,
  type WorldEntrySummary,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import {
  WORLD_CATEGORY_META,
  WORLD_CATEGORY_ORDER,
  relativeTime,
} from "@/lib/format";
import type { WorldCategory } from "@ai-novel/shared";
import {
  DeleteWorldEntryDialog,
  WorldEntryEditorDialog,
} from "@/components/WorldEntryEditor";

export default function WorldPage() {
  return (
    <Suspense fallback={<LoadingShell hint="正在加载世界观…" />}>
      <WorldInner />
    </Suspense>
  );
}

function WorldInner() {
  const searchParams = useSearchParams();
  const workId = searchParams.get("work");
  // 跨页定位约定：?active=<entryId>（/worldview 的「编辑 →」走这个参数）
  const urlActive = searchParams.get("active");
  const [entries, setEntries] = useState<WorldEntrySummary[] | null>(null);
  const [cat, setCat] = useState<WorldCategory>("power");
  // 被定位的条目：自动切到它所在分类、滚进视野并高亮一下
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusedRef = useRef<HTMLElement | null>(null);
  const appliedActiveRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<WorldEntrySummary | null>(null);
  // 历史分类默认按年代排时间轴；卡片视图保留编辑 / 删除按钮
  const [histView, setHistView] = useState<"timeline" | "cards">("timeline");
  const [deleting, setDeleting] = useState<WorldEntrySummary | null>(null);
  // 世界规则一致性问题(scope=world_entry / rule_break 类)。
  // "没问题"有三种：没体检过 / 体检过且干净 / 请求失败，只有中间那种配显示绿勾
  const [issues, setIssues] = useState<ConsistencyIssueDTO[] | null>(null);
  const [issuesReport, setIssuesReport] = useState<AnalysisReportDTO | null>(
    null,
  );
  const [issuesError, setIssuesError] = useState<string | null>(null);
  const [issuesTick, setIssuesTick] = useState(0);
  // AI 批量生成导入后 +1，触发列表静默重拉（否则要手动刷新页面才能看到）
  const [reloadTick, setReloadTick] = useState(0);
  const { open: openTool, host: toolsHost } = useToolsHost({
    defaultWorkId: workId ?? undefined,
    onImported: () => setReloadTick((t) => t + 1),
  });

  useEffect(() => {
    if (!workId) return;
    let alive = true;
    // 静默重拉（reloadTick > 0）不清空列表，避免闪烁
    if (reloadTick === 0) setEntries(null);
    setError(null);
    apiWorldEntries
      .list(workId)
      .then((rows) => {
        if (!alive) return;
        setEntries(rows);
        if (reloadTick === 0) {
          const target = urlActive
            ? rows.find((r) => r.id === urlActive)
            : undefined;
          if (target) {
            appliedActiveRef.current = target.id;
            setCat(target.category);
            setFocusId(target.id);
          } else {
            // 默认选第一个有内容的分类，避免空页面（仅首次；重拉保持用户当前分类）
            const firstCatWithRows = WORLD_CATEGORY_ORDER.find((c) =>
              rows.some((r) => r.category === c),
            );
            if (firstCatWithRows) setCat(firstCatWithRows);
          }
        }
      })
      .catch((e) => {
        if (!alive) return;
        setError(formatApiError(e, { fallback: "世界观加载失败" }));
        setEntries([]);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId, reloadTick]);

  // 同页面内再次跳转（组件不重新挂载）时补上定位。每个值只消费一次，
  // 否则保存条目后 entries 换引用会把用户手切的分类弹回去。
  useEffect(() => {
    if (!urlActive || !entries) return;
    if (appliedActiveRef.current === urlActive) return;
    const target = entries.find((e) => e.id === urlActive);
    if (!target) return;
    appliedActiveRef.current = urlActive;
    setCat(target.category);
    setFocusId(target.id);
  }, [urlActive, entries]);

  // 高亮只是"这条就是你要找的"的一次性提示，滚进视野后自动褪掉
  useEffect(() => {
    if (!focusId) return;
    focusedRef.current?.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setFocusId(null), 2600);
    return () => clearTimeout(timer);
  }, [focusId]);

  useEffect(() => {
    if (!workId) return;
    let alive = true;
    setIssues(null);
    setIssuesError(null);
    Promise.all([
      apiIssues.listByWork(workId, { scope: "world_entry", resolved: false }),
      apiReports.latest(workId),
    ])
      .then(([rows, report]) => {
        if (!alive) return;
        setIssues(rows);
        setIssuesReport(report ?? null);
      })
      .catch((e) => {
        if (!alive) return;
        setIssuesError(
          formatApiError(e, { fallback: "一致性数据加载失败" }),
        );
      });
    return () => {
      alive = false;
    };
  }, [workId, issuesTick]);

  const counts = useMemo(() => {
    const out: Record<WorldCategory, number> = {
      power: 0,
      race: 0,
      geo: 0,
      rule: 0,
      history: 0,
    };
    (entries ?? []).forEach((e) => {
      out[e.category] = (out[e.category] ?? 0) + 1;
    });
    return out;
  }, [entries]);

  const list = useMemo(
    () => (entries ?? []).filter((e) => e.category === cat),
    [entries, cat],
  );

  if (!workId) {
    return <NoWorkShell />;
  }
  if (entries === null) {
    return <LoadingShell hint="正在加载世界观…" />;
  }
  if (error) {
    // 失败态不能复用 loading 壳：同样是灰色居中文字，用户以为还在转
    return (
      <div className="flex-1 grid place-items-center p-8">
        <div className="max-w-sm text-center">
          <p className="text-[13px] text-danger leading-relaxed">{error}</p>
          <button
            onClick={() => setReloadTick((t) => t + 1)}
            className="mt-3 h-8 px-4 rounded-lg bg-brand text-white text-[12.5px] hover:bg-brand-strong"
          >
            重试
          </button>
        </div>
      </div>
    );
  }

  const handleSaved = (saved: WorldEntrySummary) => {
    setEntries((prev) => {
      if (!prev) return [saved];
      const idx = prev.findIndex((e) => e.id === saved.id);
      if (idx === -1) return [...prev, saved];
      const next = [...prev];
      next[idx] = saved;
      return next;
    });
    setCat(saved.category);
    setCreating(false);
    setEditing(null);
  };

  const handleDeleted = (id: string) => {
    setEntries((prev) => (prev ? prev.filter((e) => e.id !== id) : prev));
    setDeleting(null);
  };

  const total = entries.length;

  return (
    <div className="flex-1 flex flex-col min-h-0 gap-2 p-2">
      <SubNavHint>世界观一旦自相矛盾，就再难补救</SubNavHint>

      <div className="flex-1 grid grid-cols-12 gap-2 min-h-0">
        {/* 左：分类 */}
        <aside className="col-span-3 bg-panel rounded-xl shadow-sm flex flex-col overflow-hidden">
          <div className="p-3 border-b border-border-soft space-y-2">
            <button
              onClick={() => setCreating(true)}
              className="w-full flex items-center justify-center gap-1.5 h-9 rounded-lg bg-brand text-white text-[13px] font-medium hover:bg-brand-strong"
            >
              <IconPlus width={14} height={14} />
              新建条目
            </button>
            <button
              onClick={() => openTool("world_batch", workId)}
              className="w-full flex items-center justify-center gap-1.5 h-9 rounded-lg border border-border bg-bg text-text text-[13px] font-medium hover:border-brand hover:text-brand"
            >
              <IconLightning width={14} height={14} />
              AI 批量生成
            </button>
          </div>
          <ScrollArea className="flex-1 min-h-0" viewportClassName="p-2">
            <div className="space-y-1">
              {WORLD_CATEGORY_ORDER.map((c) => {
                const meta = WORLD_CATEGORY_META[c];
                const active = c === cat;
                return (
                  <button
                    key={c}
                    onClick={() => setCat(c)}
                    className={`w-full flex items-center gap-2 p-2 rounded-lg text-[13px] transition-colors ${
                      active
                        ? "bg-bg text-text font-medium ring-1 ring-border"
                        : "text-text-soft hover:bg-bg"
                    }`}
                  >
                    <span
                      className={`w-7 h-7 rounded-md grid place-items-center text-[11px] font-bold ${meta.color}`}
                    >
                      {counts[c]}
                    </span>
                    <span className="flex-1 text-left">{meta.name}</span>
                    {active && <span className="w-1 h-4 rounded-full bg-brand" />}
                  </button>
                );
              })}
            </div>
          </ScrollArea>

          <div className="p-3 border-t border-border-soft text-[11px] text-text-mute">
            <div className="flex items-center gap-1.5">
              <IconGlobe width={12} height={12} />共 {total} 条设定
            </div>
          </div>
        </aside>

        {/* 中：条目列表 */}
        <main className="col-span-6 bg-panel rounded-xl shadow-sm overflow-hidden flex flex-col">
          <ScrollArea className="flex-1 min-h-0" viewportClassName="p-5">
            {cat === "history" && list.length > 0 && (
              <div className="flex items-center gap-0.5 p-0.5 bg-bg rounded-md w-fit mb-3">
                {(
                  [
                    ["timeline", "时间轴"],
                    ["cards", "卡片"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    onClick={() => setHistView(k)}
                    className={`px-3 h-7 text-[12px] rounded ${
                      histView === k ? "bg-panel text-brand font-medium shadow-sm" : "text-text-soft hover:text-text"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {cat === "history" && histView === "timeline" && list.length > 0 ? (
              <WorldTimeline entries={list} workId={workId} onView={setEditing} />
            ) : (
            <div className="space-y-3">
              {list.map((e) => (
                <article
                  key={e.id}
                  ref={e.id === focusId ? focusedRef : undefined}
                  className={`group rounded-xl border p-4 transition-colors ${
                    e.forbidden
                      ? "border-danger/40 hover:border-danger"
                      : "border-border hover:border-brand"
                  } ${e.id === focusId ? "ring-2 ring-brand ring-offset-2 ring-offset-panel" : ""}`}
                >
                  <div className="flex items-start gap-2 mb-2">
                    <div className="flex-1 min-w-0 flex items-center gap-2">
                      <h3 className="text-[15px] font-semibold">{e.title}</h3>
                      {e.forbidden && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-danger/10 text-danger">
                          禁忌
                        </span>
                      )}
                      {e.pinned && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-soft text-brand">
                          置顶
                        </span>
                      )}
                    </div>
                    {/* 全透明按钮在触屏上永远看不见，键盘却能 Tab 到它；
                        给一个常驻的浅可见度，hover / 聚焦时再变实 */}
                    <div className="flex items-center gap-1 opacity-60 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        onClick={() => setEditing(e)}
                        className="px-2 h-7 rounded-md bg-bg hover:bg-border text-[11.5px] text-text-soft"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() => setDeleting(e)}
                        className="px-2 h-7 rounded-md bg-bg hover:bg-danger/10 hover:text-danger text-[11.5px] text-text-mute"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <EntryBody summary={e.summary} desc={e.desc} />
                  {e.rules.length > 0 && (
                    <ul className="space-y-1 text-[12px] text-text-soft">
                      {e.rules.map((r, j) => (
                        <li key={j} className="flex gap-2">
                          <span className="w-1 h-1 rounded-full bg-text-mute mt-1.5 shrink-0" />
                          {r}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
              {list.length === 0 && (
                <div className="py-20 text-center text-text-mute text-[13px]">
                  该分类暂无条目
                </div>
              )}
            </div>
            )}
          </ScrollArea>
        </main>

        {/* 右：AI 一致性 */}
        <aside className="col-span-3 bg-panel rounded-xl shadow-sm overflow-hidden flex flex-col">
          <ScrollArea className="flex-1 min-h-0" viewportClassName="p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-1.5">
                <IconLightning width={14} height={14} className="text-brand" />
                <span className="text-[13px] font-semibold">设定一致性</span>
              </div>
              <Link
                href={`/analyze?work=${workId}`}
                className="text-[11px] text-brand hover:underline"
              >
                体检报告 →
              </Link>
            </div>
            {issuesError ? (
              <p className="text-[12px] text-danger leading-relaxed">
                {issuesError}
                <button
                  onClick={() => setIssuesTick((t) => t + 1)}
                  className="ml-1 text-brand hover:underline"
                >
                  重试
                </button>
              </p>
            ) : issues === null ? (
              <p className="text-[12px] text-text-mute">加载中…</p>
            ) : issuesReport === null ? (
              <p className="text-[12px] text-text-mute leading-relaxed">
                这部作品还没做过一致性体检，无法判断世界规则有没有被破坏。
                <Link
                  href={`/analyze?work=${workId}`}
                  className="ml-1 text-brand hover:underline"
                >
                  去体检 →
                </Link>
              </p>
            ) : issues.length === 0 ? (
              <p className="text-[12px] text-text-mute leading-relaxed">
                <span className="text-success">✓</span> 未发现世界规则被破坏
                <span>（基于 {relativeTime(issuesReport.generatedAt)}的体检）</span>
                。要重新扫描，去
                <Link
                  href={`/analyze?work=${workId}`}
                  className="ml-1 text-brand hover:underline"
                >
                  体检报告
                </Link>
                运行整本书体检。
              </p>
            ) : (
              <>
                <p className="text-[12px] text-text-soft leading-relaxed mb-2">
                  发现 <span className="text-warn font-semibold">{issues.length}</span>{" "}
                  条世界规则破坏:
                </p>
                <ul className="space-y-2">
                  {issues.slice(0, 8).map((it) => {
                    // scopeId 就是 WorldEntry.id，条目本身就在同一页中栏，
                    // 不映射成标题的话用户只能自己全书猜是哪条规则
                    const owner = entries.find((e) => e.id === it.scopeId);
                    return (
                      <li
                        key={it.id}
                        className="text-[12px] border-l-2 pl-2"
                        style={{
                          borderColor:
                            it.level === "high"
                              ? "rgb(239 68 68)"
                              : it.level === "mid"
                                ? "rgb(234 179 8)"
                                : "rgb(148 163 184)",
                        }}
                      >
                        <div className="font-medium text-text">{it.title}</div>
                        {owner && (
                          <button
                            onClick={() => {
                              setCat(owner.category);
                              setFocusId(owner.id);
                            }}
                            className="mt-0.5 text-[10.5px] px-1.5 py-0.5 rounded bg-bg text-text-soft hover:bg-brand-soft hover:text-brand transition-colors"
                          >
                            {owner.title}
                          </button>
                        )}
                        {it.detail && (
                          <div className="text-[11px] text-text-mute leading-relaxed mt-0.5 line-clamp-2">
                            {it.detail}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {issues.length > 8 && (
                  <p className="mt-2 text-[11px] text-text-mute">
                    还有 {issues.length - 8} 条，
                    <Link
                      href={`/analyze?work=${workId}`}
                      className="text-brand hover:underline"
                    >
                      去体检报告查看
                    </Link>
                  </p>
                )}
              </>
            )}
          </ScrollArea>
        </aside>
      </div>

      {(creating || editing) && (
        <WorldEntryEditorDialog
          mode={editing ? "edit" : "create"}
          workId={workId}
          defaultCategory={cat}
          initial={editing ?? undefined}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSaved={handleSaved}
        />
      )}
      {deleting && (
        <DeleteWorldEntryDialog
          entry={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => handleDeleted(deleting.id)}
        />
      )}
      {toolsHost}
    </div>
  );
}

function NoWorkShell() {
  return (
    <div className="flex-1 grid place-items-center p-8">
      <div className="max-w-sm text-center">
        <h2 className="text-[18px] font-semibold mb-2">需要先选择一部作品</h2>
        <p className="text-[13px] text-text-mute mb-5 leading-relaxed">
          世界观按作品维度展示。请从「我的小说」选择作品后，从写作页跳转过来，或直接使用 URL 参数 <code>?work=...</code>
        </p>
        <Link
          href="/works"
          className="inline-flex items-center justify-center h-9 px-5 rounded-lg bg-brand text-white text-[13px] font-medium hover:bg-brand-strong"
        >
          打开我的小说
        </Link>
      </div>
    </div>
  );
}

function LoadingShell({ hint }: { hint: string }) {
  return (
    <div className="flex-1 grid place-items-center text-text-mute text-[13px]">
      {hint}
    </div>
  );
}

/**
 * 卡片正文：一句话 summary 打头，完整描述（约束 / 代价 / 缺口）跟在后面。
 * 之前只显示 summary，150 字的完整规则藏在「编辑」弹窗里，作者得一条条点开才看得到。
 */
function EntryBody({ summary, desc }: { summary: string | null; desc: string | null }) {
  const [open, setOpen] = useState(false);
  const s = summary?.trim() || "";
  const d = desc?.trim() || "";
  if (!s && !d) return null;
  const long = d.length > 120;
  return (
    <div className="mb-2">
      {s && <p className="text-[13px] text-text leading-relaxed">{s}</p>}
      {d && d !== s && (
        <>
          <p
            className={`mt-1 text-[12.5px] text-text-soft leading-relaxed whitespace-pre-wrap ${
              open ? "" : "line-clamp-4"
            }`}
          >
            {d}
          </p>
          {long && (
            <button
              onClick={() => setOpen((v) => !v)}
              className="mt-0.5 text-[11.5px] text-brand hover:underline"
            >
              {open ? "收起" : "展开全文"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
