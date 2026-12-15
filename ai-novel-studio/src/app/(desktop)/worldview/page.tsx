"use client";

import { CrossWorkTimeline } from "@/components/CrossWorkTimeline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { IconClose, IconGlobe } from "@/components/icons";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import {
  apiCrossWorld,
  apiWorldTemplates,
  type CrossWorkWorldEntryItem,
  type WorkSummary,
  type WorldTemplateDTO,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { useWorkOptions } from "@/lib/hooks/useWorkOptions";
import { WORLD_CATEGORY_META, WORLD_CATEGORY_ORDER } from "@/lib/format";
import type { WorldCategory } from "@ai-novel/shared";

const ALL: "all" = "all";
const PAGE_SIZE = 60;
/** 搜索防抖：与 ⌘K 全局搜索面板、灵感库 / 素材库保持一致 */
const SEARCH_DEBOUNCE_MS = 300;

/** 后端对 category 不做枚举校验，历史脏数据不能让整页崩在 `meta.color` 上。 */
function catMeta(c: WorldCategory | string): { name: string; color: string } {
  return (
    WORLD_CATEGORY_META[c as WorldCategory] ?? {
      name: String(c),
      color: "bg-bg text-text-mute",
    }
  );
}

export default function WorldviewPage() {
  const router = useRouter();
  const [entries, setEntries] = useState<CrossWorkWorldEntryItem[] | null>(
    null,
  );
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [templates, setTemplates] = useState<WorldTemplateDTO[]>([]);
  const [templateTick, setTemplateTick] = useState(0);
  const { works, error: worksError } = useWorkOptions();
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 筛选
  const [workId, setWorkId] = useState<string>(ALL);
  const [category, setCategory] = useState<"all" | WorldCategory>(ALL);
  // 「历史 & 时间线」类别下可切到跨作品时间轴（每部作品一行）
  const [histView, setHistView] = useState<"cards" | "timeline">("timeline");
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [flag, setFlag] = useState<"none" | "pinned" | "forbidden">("none");

  // 选条目（用于建模板）。存整条快照而不是 id：
  // 切走筛选后弹窗仍要能列出选了什么、并据此推断主类别。
  const [selected, setSelected] = useState<
    Map<string, CrossWorkWorldEntryItem>
  >(new Map());

  // 弹窗
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [applyingTemplate, setApplyingTemplate] =
    useState<WorldTemplateDTO | null>(null);
  const [pendingDeleteTpl, setPendingDeleteTpl] =
    useState<WorldTemplateDTO | null>(null);
  const [deletingTpl, setDeletingTpl] = useState(false);

  // 请求序号：快速切作品时，先发的慢响应不能覆盖后发的快响应
  const reqSeq = useRef(0);

  const showToast = useCallback((msg: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  // 模板列表只在增删改之后刷新，不跟着筛选重拉
  useEffect(() => {
    apiWorldTemplates
      .list()
      .then(setTemplates)
      .catch(() => setTemplates([]));
  }, [templateTick]);

  useEffect(() => {
    const t = setTimeout(() => setQuery(keyword.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [keyword]);

  // workId / q 进请求；category 与 flag 留在前端：chip 上的计数必须对
  // "未按类别过滤的集合"聚合，否则选中某一类之后其余类别全变 0。
  const baseQuery = useCallback(
    () => ({
      workId: workId === ALL ? undefined : workId,
      q: query || undefined,
      limit: PAGE_SIZE,
    }),
    [workId, query],
  );

  const reload = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setError(null);
    try {
      const list = await apiCrossWorld.listEntries(baseQuery());
      if (seq !== reqSeq.current) return;
      setEntries(list.items);
      setNextCursor(list.nextCursor);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setError(formatApiError(e, { fallback: "世界观设定加载失败" }));
      setEntries([]);
      setNextCursor(null);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [baseQuery]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const loadMore = useCallback(async () => {
    // 首屏重载期间不允许翻页：那会拿旧 cursor 配新筛选，且会作废重载的结果
    if (!nextCursor || loadingMore || loading) return;
    const seq = ++reqSeq.current;
    setLoadingMore(true);
    try {
      const list = await apiCrossWorld.listEntries({
        ...baseQuery(),
        cursor: nextCursor,
      });
      if (seq !== reqSeq.current) return;
      // 排序是「置顶优先」而游标只编码 createdAt_id，边界附近的置顶项会重复出现
      setEntries((prev) => {
        const seen = new Set((prev ?? []).map((i) => i.id));
        return [...(prev ?? []), ...list.items.filter((i) => !seen.has(i.id))];
      });
      setNextCursor(list.nextCursor);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      showToast(formatApiError(e, { fallback: "加载更多失败" }));
    } finally {
      // 无条件释放：被重载作废时若不释放，按钮会永久停在禁用态
      setLoadingMore(false);
    }
  }, [baseQuery, nextCursor, loadingMore, loading, showToast]);

  const filtered = useMemo(() => {
    if (!entries) return [];
    return entries.filter((it) => {
      if (category !== ALL && it.category !== category) return false;
      if (flag === "pinned" && !it.pinned) return false;
      if (flag === "forbidden" && !it.forbidden) return false;
      return true;
    });
  }, [entries, category, flag]);

  const stats = useMemo(() => {
    const ag: Partial<Record<WorldCategory, number>> = {};
    let pinned = 0;
    let forbidden = 0;
    for (const it of entries ?? []) {
      ag[it.category] = (ag[it.category] ?? 0) + 1;
      if (it.pinned) pinned += 1;
      if (it.forbidden) forbidden += 1;
    }
    return { byCategory: ag, pinned, forbidden };
  }, [entries]);

  // workId 也算筛选：选了某部作品又没有条目时，"还没有世界观条目"是假话
  const hasFilters =
    query.length > 0 || category !== ALL || flag !== "none" || workId !== ALL;

  const clearFilters = () => {
    setKeyword("");
    setCategory(ALL);
    setFlag("none");
    setWorkId(ALL);
  };

  const toggleSelect = useCallback((item: CrossWorkWorldEntryItem) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.set(item.id, item);
      return next;
    });
  }, []);

  const confirmDeleteTemplate = async () => {
    if (!pendingDeleteTpl) return;
    setDeletingTpl(true);
    try {
      await apiWorldTemplates.remove(pendingDeleteTpl.id);
      setPendingDeleteTpl(null);
      showToast("模板已删除");
      setTemplateTick((t) => t + 1);
    } catch (e) {
      showToast(formatApiError(e, { fallback: "删除失败，请重试" }));
    } finally {
      setDeletingTpl(false);
    }
  };

  const shown = entries?.length ?? 0;

  return (
    <div className="flex flex-col gap-4 min-h-0">
      <header className="flex items-center gap-3">
        <div className="w-10 h-10 grid place-items-center rounded-lg bg-bg text-text-soft">
          <IconGlobe width={20} height={20} />
        </div>
        <div className="flex-1">
          <h1 className="text-[18px] font-semibold text-text">世界观设定</h1>
          <p className="text-[12.5px] text-text-mute">
            跨作品的力量体系、规则与禁忌、地理与势力的中心化管理。可一键导入到具体小说。
          </p>
        </div>
        {selected.size > 0 && (
          <div className="flex items-center gap-2">
            <button
              onClick={() => setCreatingTemplate(true)}
              className="px-3 h-8 rounded-lg bg-brand text-white text-[12.5px] hover:opacity-90"
            >
              将 {selected.size} 项打包为模板
            </button>
            <button
              onClick={() => setSelected(new Map())}
              className="px-3 h-8 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft"
            >
              清空选择 ({selected.size})
            </button>
          </div>
        )}
      </header>

      {error && (
        <div className="px-4 py-2 rounded-lg bg-danger/10 text-[12.5px] text-danger flex items-center gap-3">
          <span className="flex-1">{error}</span>
          <button
            onClick={() => void reload()}
            className="px-2.5 h-7 rounded-md bg-panel text-[11.5px] text-text-soft hover:text-text"
          >
            重试
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr] gap-4 min-h-0">
        {/* 左：模板列表 */}
        <aside className="bg-panel rounded-xl shadow-sm flex flex-col overflow-hidden">
          <header className="px-4 h-12 flex items-center gap-2 border-b border-border-soft">
            <div className="text-[13px] font-medium text-text flex-1">
              模板（{templates.length}）
            </div>
            <span className="text-[11px] text-text-mute">复用打包的设定</span>
          </header>
          <ScrollArea className="flex-1" viewportClassName="p-3">
            {templates.length === 0 ? (
              <div className="text-center text-[12px] text-text-mute py-12 px-2 leading-relaxed">
                还没有模板。
                <br />
                在右侧勾选若干条目，
                <br />
                顶部出现&quot;打包为模板&quot;按钮。
              </div>
            ) : (
              <ul className="space-y-2">
                {templates.map((t) => (
                  <TemplateCard
                    key={t.id}
                    tpl={t}
                    onApply={() => setApplyingTemplate(t)}
                    onDelete={() => setPendingDeleteTpl(t)}
                  />
                ))}
              </ul>
            )}
          </ScrollArea>
        </aside>

        {/* 右：条目列表 */}
        <div className="bg-panel rounded-xl shadow-sm flex flex-col overflow-hidden">
          <header className="px-4 py-3 border-b border-border-soft flex flex-col gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative">
                <input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="搜索标题 / 摘要 / 描述"
                  aria-label="搜索世界观条目"
                  className="h-8 pl-3 pr-8 rounded-lg bg-bg text-[12.5px] text-text border border-border-soft focus:outline-none focus:border-brand min-w-[200px]"
                />
                {keyword && (
                  <button
                    onClick={() => setKeyword("")}
                    title="清除搜索"
                    aria-label="清除搜索"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 inline-flex items-center justify-center rounded text-text-mute hover:text-text hover:bg-border/60"
                  >
                    <IconClose width={10} height={10} />
                  </button>
                )}
              </div>
              <Select
                value={workId}
                onChange={setWorkId}
                options={[
                  { value: ALL, label: "全部作品" },
                  ...works.map((w) => ({ value: w.id, label: w.title })),
                ]}
                className="min-w-[140px]"
              />
              {worksError && (
                <span className="text-[11px] text-danger">
                  作品列表没加载出来
                </span>
              )}
              <span className="ml-auto text-[11px] text-text-mute tabular-nums">
                {loading
                  ? query
                    ? "搜索中…"
                    : "加载中…"
                  : error
                    ? ""
                    : nextCursor
                      ? `已加载 ${shown} 条 · 还有更多`
                      : `共 ${shown} 条`}
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                onClick={() => setCategory(ALL)}
                className={`px-2.5 h-7 rounded-full text-[11.5px] flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                  category === ALL
                    ? "bg-brand text-white"
                    : "bg-bg text-text-soft hover:bg-border"
                }`}
              >
                全部
                <span
                  className={`text-[10px] ${
                    category === ALL ? "opacity-80" : "text-text-mute"
                  }`}
                >
                  {shown}
                </span>
              </button>
              {WORLD_CATEGORY_ORDER.map((cat) => {
                const meta = catMeta(cat);
                const count = stats.byCategory[cat] ?? 0;
                const active = category === cat;
                return (
                  <button
                    key={cat}
                    onClick={() => setCategory(cat)}
                    className={`px-2.5 h-7 rounded-full text-[11.5px] flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? "bg-brand text-white"
                        : `${meta.color} hover:opacity-80`
                    }`}
                  >
                    {meta.name}
                    <span
                      className={`text-[10px] ${active ? "opacity-80" : ""}`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
              <div className="inline-flex items-center gap-1.5">
                <button
                  onClick={() =>
                    setFlag((f) => (f === "pinned" ? "none" : "pinned"))
                  }
                  className={`px-2.5 h-7 rounded-full text-[11.5px] flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                    flag === "pinned"
                      ? "bg-amber-500 text-white"
                      : "bg-bg text-text-soft hover:bg-border"
                  }`}
                >
                  ★ 仅置顶
                  <span
                    className={`text-[10px] ${
                      flag === "pinned" ? "opacity-80" : "text-text-mute"
                    }`}
                  >
                    {stats.pinned}
                  </span>
                </button>
                <button
                  onClick={() =>
                    setFlag((f) => (f === "forbidden" ? "none" : "forbidden"))
                  }
                  className={`px-2.5 h-7 rounded-full text-[11.5px] flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                    flag === "forbidden"
                      ? "bg-danger text-white"
                      : "bg-bg text-text-soft hover:bg-border"
                  }`}
                >
                  禁忌
                  <span
                    className={`text-[10px] ${
                      flag === "forbidden" ? "opacity-80" : "text-text-mute"
                    }`}
                  >
                    {stats.forbidden}
                  </span>
                </button>
              </div>
            </div>
          </header>
          {category === "history" && filtered.length > 0 && (
            <div className="px-3 pt-3 flex items-center gap-0.5">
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
                    histView === k ? "bg-brand-soft text-brand font-medium" : "text-text-soft hover:text-text"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <ScrollArea className="flex-1">
            {entries === null ? (
              <div className="px-5 py-12 text-center text-[13px] text-text-mute">
                加载中…
              </div>
            ) : filtered.length === 0 ? (
              // 拉取失败时上方已有红条 + 重试，不要再叠一个空态把错误说成"没有数据"
              error ? null : hasFilters ? (
                <div className="px-5 py-16 text-center">
                  <div className="text-[13.5px] text-text-soft mb-1">
                    没有匹配的世界观条目
                  </div>
                  <p className="text-[12px] text-text-mute leading-relaxed mb-4">
                    换个关键词，或者放宽类别 / 标记筛选。
                  </p>
                  <button
                    onClick={clearFilters}
                    className="px-4 h-8 rounded-md text-[12.5px] bg-bg border border-border-soft text-text-soft hover:text-text hover:border-border transition-colors"
                  >
                    清除全部筛选
                  </button>
                </div>
              ) : (
                <div className="px-5 py-16 text-center">
                  <div className="text-[13.5px] text-text-soft mb-1">
                    还没有世界观条目
                  </div>
                  <p className="text-[12px] text-text-mute leading-relaxed max-w-[420px] mx-auto">
                    在某个作品里建条目，或者跑创建引导自动生成 —
                    它们会自动汇聚到这里。
                  </p>
                </div>
              )
            ) : category === "history" && histView === "timeline" ? (
              <CrossWorkTimeline
                items={filtered}
                onJump={(it) => router.push(`/world?work=${it.workId}&active=${it.id}`)}
              />
            ) : (
              <>
                <ul className="grid grid-cols-1 md:grid-cols-2 gap-2.5 p-3">
                  {filtered.map((it) => (
                    <EntryCard
                      key={it.id}
                      item={it}
                      selected={selected.has(it.id)}
                      onToggleSelect={() => toggleSelect(it)}
                      onJump={() =>
                        router.push(`/world?work=${it.workId}&active=${it.id}`)
                      }
                    />
                  ))}
                </ul>
                {nextCursor && (
                  <div className="pb-4 flex flex-col items-center gap-1.5">
                    <button
                      onClick={() => void loadMore()}
                      disabled={loadingMore || loading}
                      className="px-4 h-8 rounded-md text-[12.5px] bg-bg border border-border-soft text-text-soft hover:text-text hover:border-border disabled:opacity-50 transition-colors"
                    >
                      {loadingMore ? "加载中…" : "加载更多"}
                    </button>
                    <span className="text-[11px] text-text-mute tabular-nums">
                      已加载 {shown} 条
                    </span>
                  </div>
                )}
              </>
            )}
          </ScrollArea>
        </div>
      </div>

      {/* 创建模板弹窗 */}
      {creatingTemplate && (
        <CreateTemplateDialog
          items={Array.from(selected.values())}
          onClose={() => setCreatingTemplate(false)}
          onCreated={() => {
            setCreatingTemplate(false);
            setSelected(new Map());
            showToast("模板创建成功");
            setTemplateTick((t) => t + 1);
          }}
        />
      )}

      {/* 应用模板弹窗 */}
      {applyingTemplate && (
        <ApplyTemplateDialog
          tpl={applyingTemplate}
          works={works}
          onClose={() => setApplyingTemplate(null)}
          onApplied={(workTitle, count, skipped) => {
            setApplyingTemplate(null);
            showToast(
              count === 0 && skipped > 0
                ? `《${workTitle}》已有这些设定，没有重复导入`
                : `已向《${workTitle}》导入 ${count} 条规则` +
                    (skipped > 0 ? `（${skipped} 条已存在，已跳过）` : ""),
            );
            void reload();
          }}
        />
      )}

      {pendingDeleteTpl && (
        <ConfirmDialog
          title="删除这个模板？"
          desc={`「${pendingDeleteTpl.name}」会被永久删除。已经应用到作品里的规则副本不受影响。`}
          confirmText="删除"
          busy={deletingTpl}
          onCancel={() => !deletingTpl && setPendingDeleteTpl(null)}
          onConfirm={() => void confirmDeleteTemplate()}
        />
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-lg bg-text/95 text-white text-[12.5px] shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}

// ============== 子组件 ==============

function EntryCard({
  item,
  selected,
  onToggleSelect,
  onJump,
}: {
  item: CrossWorkWorldEntryItem;
  selected: boolean;
  onToggleSelect: () => void;
  onJump: () => void;
}) {
  const meta = catMeta(item.category);
  return (
    <li
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={onToggleSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggleSelect();
        }
      }}
      className={`p-3 rounded-lg cursor-pointer transition-all border focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
        selected
          ? "bg-brand-soft/40 border-brand"
          : item.forbidden
            ? "bg-bg border-danger/40 hover:border-danger"
            : "bg-bg border-transparent hover:border-border-soft"
      }`}
    >
      <div className="flex items-start gap-2 mb-1.5">
        <span
          className={`shrink-0 px-2 h-5 inline-flex items-center rounded text-[10.5px] ${meta.color}`}
        >
          {meta.name}
        </span>
        <div className="flex-1 min-w-0 flex items-center gap-1.5">
          <span
            className="text-[13px] font-semibold text-text truncate"
            title={item.title}
          >
            {item.title}
          </span>
          {item.forbidden && (
            <span className="px-1.5 h-[16px] inline-flex items-center rounded text-[10px] bg-danger/10 text-danger whitespace-nowrap shrink-0">
              禁忌
            </span>
          )}
          {item.pinned && (
            <span className="text-[10.5px] text-amber-500 whitespace-nowrap shrink-0">
              ★ 置顶
            </span>
          )}
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onJump();
          }}
          title="去该作品的世界观页编辑"
          className="text-[10.5px] text-text-mute hover:text-brand"
        >
          编辑 →
        </button>
      </div>
      {item.summary && (
        <p className="text-[12px] text-text-soft leading-relaxed line-clamp-2 mb-2">
          {item.summary}
        </p>
      )}
      <div className="text-[10.5px] text-text-mute flex items-center gap-2">
        <span
          className="w-2 h-2 rounded-sm shrink-0"
          style={{ backgroundColor: item.workCoverColor }}
        />
        <span className="truncate flex-1">《{item.workTitle}》</span>
        <span>用于 {item.usedInChapterCount} 章</span>
      </div>
    </li>
  );
}

function TemplateCard({
  tpl,
  onApply,
  onDelete,
}: {
  tpl: WorldTemplateDTO;
  onApply: () => void;
  onDelete: () => void;
}) {
  const meta = catMeta(tpl.category);
  return (
    <li className="bg-bg rounded-lg p-3 border border-border-soft">
      <div className="flex items-start gap-1.5">
        <span
          className={`shrink-0 px-1.5 h-5 inline-flex items-center rounded text-[10.5px] ${meta.color}`}
        >
          {meta.name}
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[12.5px] font-semibold text-text truncate">
            {tpl.name}
          </div>
        </div>
      </div>
      {tpl.description && (
        <p className="mt-1.5 text-[11.5px] text-text-soft leading-relaxed line-clamp-2">
          {tpl.description}
        </p>
      )}
      <div className="mt-2 text-[11px] text-text-mute leading-relaxed">
        包含：
        {tpl.entryTitles.slice(0, 3).map((t, i) => (
          <span key={i}>
            {i > 0 && "、"}
            {t}
          </span>
        ))}
        {tpl.entryTitles.length > 3 && (
          <span> 等 {tpl.entryTitles.length} 项</span>
        )}
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        <button
          onClick={onApply}
          className="flex-1 h-7 rounded-md bg-brand text-white text-[11.5px] hover:opacity-90"
        >
          应用到作品
        </button>
        <button
          onClick={onDelete}
          className="px-2 h-7 rounded-md text-[11.5px] text-text-mute hover:bg-danger/10 hover:text-danger"
        >
          删除
        </button>
      </div>
    </li>
  );
}

function ConfirmDialog({
  title,
  desc,
  confirmText,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string;
  desc: string;
  confirmText: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-[55] grid place-items-center bg-black/30 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-[400px] bg-panel rounded-xl shadow-xl p-5">
        <div className="text-[14px] font-semibold text-text mb-1.5">
          {title}
        </div>
        <div className="text-[12.5px] text-text-soft leading-relaxed">
          {desc}
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={onCancel}
            disabled={busy}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className="px-4 h-9 rounded-lg bg-danger text-white text-[12.5px] hover:opacity-90 disabled:opacity-60"
          >
            {busy ? "删除中…" : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

function CreateTemplateDialog({
  items,
  onClose,
  onCreated,
}: {
  items: CrossWorkWorldEntryItem[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const defaultCategory: WorldCategory = items[0]?.category ?? "rule";
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<WorldCategory>(defaultCategory);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const dirty = name.trim().length > 0 || description.trim().length > 0;

  const requestClose = useCallback(() => {
    if (busy) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [busy, dirty, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClose]);

  const handle = async () => {
    if (!name.trim()) {
      setErr("请填写模板名");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await apiWorldTemplates.create({
        name: name.trim(),
        description: description.trim() || undefined,
        category,
        entryIds: items.map((i) => i.id),
      });
      onCreated();
    } catch (e) {
      setErr(formatApiError(e, { fallback: "创建失败，请重试" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="w-[480px] bg-panel rounded-xl shadow-xl p-5">
        <div className="text-[15px] font-semibold text-text mb-1">
          打包为模板
        </div>
        <div className="text-[12px] text-text-soft mb-4">
          已选 {items.length} 项世界观条目，可作为整组在新作品中复用。
        </div>

        <label className="block text-[11.5px] text-text-mute mb-1">
          模板名 *
        </label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="如：东方修真力量体系 v1"
          maxLength={60}
          className="w-full h-9 px-3 rounded-md bg-bg text-[12.5px] text-text border border-border-soft focus:outline-none focus:border-brand"
          autoFocus
        />

        <label className="block text-[11.5px] text-text-mute mt-3 mb-1">
          描述（可选）
        </label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          maxLength={200}
          placeholder="一句话说明这个模板适合什么类型的故事"
          className="w-full px-3 py-2 rounded-md bg-bg text-[12.5px] text-text border border-border-soft focus:outline-none focus:border-brand resize-none"
        />

        <label className="block text-[11.5px] text-text-mute mt-3 mb-1">
          主类别
        </label>
        <Select<WorldCategory>
          value={category}
          onChange={setCategory}
          options={WORLD_CATEGORY_ORDER.map((c) => ({
            value: c,
            label: catMeta(c).name,
          }))}
          className="w-full"
        />

        <div className="mt-3 max-h-[120px] overflow-auto bg-bg rounded-md p-2 text-[11.5px] text-text-soft leading-relaxed">
          <div className="text-[10.5px] text-text-mute mb-1">包含的条目：</div>
          {items.map((it) => (
            <div key={it.id} className="truncate">
              · {it.title}
              <span className="text-text-mute">
                （{catMeta(it.category).name} · 来自《{it.workTitle}》）
              </span>
            </div>
          ))}
        </div>

        {err && (
          <div className="mt-3 px-3 py-2 rounded-md bg-danger/10 text-[12px] text-danger">
            {err}
          </div>
        )}

        {confirmDiscard ? (
          <div className="mt-4 px-3 py-2 rounded-md bg-amber-50 flex items-center gap-2">
            <span className="flex-1 text-[11.5px] text-amber-800">
              有未保存的内容，确定放弃吗？
            </span>
            <button
              onClick={() => setConfirmDiscard(false)}
              className="px-3 h-7 rounded-md text-[12px] text-amber-800 hover:bg-amber-100"
            >
              继续编辑
            </button>
            <button
              onClick={onClose}
              className="px-3 h-7 rounded-md text-[12px] bg-amber-600 text-white hover:bg-amber-700"
            >
              放弃
            </button>
          </div>
        ) : (
          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              onClick={requestClose}
              disabled={busy}
              className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
            >
              取消
            </button>
            <button
              onClick={handle}
              disabled={busy}
              className="px-4 h-9 rounded-lg bg-brand text-white text-[12.5px] hover:opacity-90 disabled:opacity-60"
            >
              {busy ? "创建中…" : "创建模板"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ApplyTemplateDialog({
  tpl,
  works,
  onClose,
  onApplied,
}: {
  tpl: WorldTemplateDTO;
  works: WorkSummary[];
  onClose: () => void;
  onApplied: (workTitle: string, count: number, skipped: number) => void;
}) {
  const [target, setTarget] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const handle = async () => {
    if (!target) {
      setErr("请选择目标作品");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await apiWorldTemplates.apply(tpl.id, { targetWorkId: target });
      const tw = works.find((w) => w.id === target);
      onApplied(tw?.title ?? "目标作品", r.createdEntryIds.length, r.skippedTitles?.length ?? 0);
    } catch (e) {
      setErr(formatApiError(e, { fallback: "应用失败，请重试" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-[440px] bg-panel rounded-xl shadow-xl p-5">
        <div className="text-[15px] font-semibold text-text mb-1">
          应用模板「{tpl.name}」
        </div>
        <div className="text-[12px] text-text-soft mb-1">
          会把模板中 {tpl.entryIds.length} 条规则
          <strong className="text-text">复制</strong>
          一份独立副本到目标作品，之后两边各改各的，互不影响。
        </div>
        <div className="text-[11.5px] text-text-mute mb-4">
          重复应用不会去重，同一个模板应用两次会得到两套同名条目。
        </div>
        <label className="block text-[11.5px] text-text-mute mb-1">
          目标作品 *
        </label>
        <Select
          value={target}
          onChange={setTarget}
          placeholder="— 选择作品 —"
          options={works.map((w) => ({ value: w.id, label: w.title }))}
          className="w-full"
        />
        {err && (
          <div className="mt-3 px-3 py-2 rounded-md bg-danger/10 text-[12px] text-danger">
            {err}
          </div>
        )}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            onClick={handle}
            disabled={busy}
            className="px-4 h-9 rounded-lg bg-brand text-white text-[12.5px] hover:opacity-90 disabled:opacity-60"
          >
            {busy ? "应用中…" : "确认应用"}
          </button>
        </div>
      </div>
    </div>
  );
}
