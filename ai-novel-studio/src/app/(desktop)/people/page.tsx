"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { IconClose, IconUsers } from "@/components/icons";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import {
  apiCrossCharacters,
  type CrossWorkCharacterItem,
  type WorkSummary,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { useWorkOptions } from "@/lib/hooks/useWorkOptions";
import { ROLE_DECOR } from "@/lib/format";
import type { CharacterRoleType } from "@ai-novel/shared";

const PAGE_SIZE = 60;
const MAX_COMPARE = 4;
/** 搜索防抖：与 ⌘K 全局搜索面板、灵感库 / 素材库保持一致 */
const SEARCH_DEBOUNCE_MS = 300;

const ROLE_FILTER: Array<{ id: "all" | CharacterRoleType; label: string }> = [
  { id: "all", label: "全部" },
  { id: "hero", label: "主角" },
  { id: "heroine", label: "女主" },
  { id: "villain", label: "反派" },
  { id: "ally", label: "盟友" },
  { id: "mystery", label: "神秘" },
  { id: "other", label: "配角" },
];

interface Toast {
  msg: string;
  href?: string;
  hrefLabel?: string;
}

export default function PeoplePage() {
  const router = useRouter();
  const [items, setItems] = useState<CrossWorkCharacterItem[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { works, error: worksError } = useWorkOptions();
  const [workId, setWorkId] = useState<string>("all");
  const [roleType, setRoleType] = useState<"all" | CharacterRoleType>("all");
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");

  // 选中对比
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // 进入对比时冻结的快照：否则搜索一下就会把对比表的列一列列抽走
  const [compareRows, setCompareRows] = useState<
    CrossWorkCharacterItem[] | null
  >(null);

  // 跨作品复制
  const [cloneTarget, setCloneTarget] = useState<CrossWorkCharacterItem | null>(
    null,
  );
  const [cloneToWorkId, setCloneToWorkId] = useState<string>("");
  const [cloneIncludeRels, setCloneIncludeRels] = useState(false);
  const [cloneBusy, setCloneBusy] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 请求序号：快速切作品时，先发的慢响应不能覆盖后发的快响应
  const reqSeq = useRef(0);

  const showToast = useCallback((t: Toast | string) => {
    const next = typeof t === "string" ? { msg: t } : t;
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(next);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  useEffect(() => {
    const t = setTimeout(() => setQuery(keyword.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [keyword]);

  // workId / q 进请求；roleType 留在前端：chip 上的计数必须对"未按类型过滤的集合"
  // 聚合，否则选中「反派」后其它类型全变 0，用户会以为这些作品里没有主角。
  const baseQuery = useCallback(
    () => ({
      workId: workId === "all" ? undefined : workId,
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
      const p = await apiCrossCharacters.list(baseQuery());
      if (seq !== reqSeq.current) return;
      setItems(p.items);
      setNextCursor(p.nextCursor);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setError(formatApiError(e, { fallback: "人物库加载失败" }));
      setItems([]);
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
      const p = await apiCrossCharacters.list({
        ...baseQuery(),
        cursor: nextCursor,
      });
      if (seq !== reqSeq.current) return;
      setItems((prev) => {
        const seen = new Set((prev ?? []).map((i) => i.id));
        return [...(prev ?? []), ...p.items.filter((i) => !seen.has(i.id))];
      });
      setNextCursor(p.nextCursor);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      showToast(formatApiError(e, { fallback: "加载更多失败" }));
    } finally {
      // 无条件释放：被重载作废时若不释放，按钮会永久停在禁用态
      setLoadingMore(false);
    }
  }, [baseQuery, nextCursor, loadingMore, loading, showToast]);

  const filtered = useMemo(() => {
    if (!items) return [];
    if (roleType === "all") return items;
    return items.filter((it) => it.roleType === roleType);
  }, [items, roleType]);

  const stats = useMemo(() => {
    const ag: Record<string, number> = {};
    for (const it of items ?? []) ag[it.roleType] = (ag[it.roleType] ?? 0) + 1;
    return ag;
  }, [items]);

  // workId 也算筛选：选了某部作品又没有角色时，"还没有角色"是假话
  const hasFilters =
    query.length > 0 || roleType !== "all" || workId !== "all";

  const clearFilters = () => {
    setKeyword("");
    setRoleType("all");
    setWorkId("all");
  };

  const toggleSelect = useCallback(
    (id: string) => {
      setSelectedIds((arr) => {
        if (arr.includes(id)) return arr.filter((x) => x !== id);
        if (arr.length >= MAX_COMPARE) {
          showToast(`最多同时对比 ${MAX_COMPARE} 个角色`);
          return arr;
        }
        return [...arr, id];
      });
    },
    [showToast],
  );

  const enterCompare = useCallback(() => {
    const rows = selectedIds
      .map((id) => (items ?? []).find((c) => c.id === id))
      .filter((c): c is CrossWorkCharacterItem => !!c);
    if (rows.length < 2) return;
    setCompareRows(rows);
  }, [selectedIds, items]);

  const handleClone = useCallback(async () => {
    if (!cloneTarget || !cloneToWorkId) return;
    setCloneBusy(true);
    try {
      const created = await apiCrossCharacters.clone(cloneTarget.id, {
        targetWorkId: cloneToWorkId,
        includeRelations: cloneIncludeRels,
      });
      const targetTitle =
        works.find((w) => w.id === cloneToWorkId)?.title ?? "目标作品";
      showToast({
        msg: `已复制到《${targetTitle}》`,
        href: `/characters?work=${cloneToWorkId}&active=${created.id}`,
        hrefLabel: "去查看",
      });
      setCloneTarget(null);
      setCloneToWorkId("");
      setCloneIncludeRels(false);
      await reload();
    } catch (e) {
      showToast(formatApiError(e, { fallback: "复制失败，请重试" }));
    } finally {
      setCloneBusy(false);
    }
  }, [cloneTarget, cloneToWorkId, cloneIncludeRels, works, reload, showToast]);

  const shown = items?.length ?? 0;

  return (
    <div className="flex flex-col gap-4 min-h-0">
      <header className="flex items-center gap-3">
        <div className="w-10 h-10 grid place-items-center rounded-lg bg-bg text-text-soft">
          <IconUsers width={20} height={20} />
        </div>
        <div className="flex-1">
          <h1 className="text-[18px] font-semibold text-text">人物库</h1>
          <p className="text-[12.5px] text-text-mute">
            所有作品的角色卡总览。支持按角色类型筛选、跨作品对比与复制。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {selectedIds.length >= 2 && !compareRows && (
            <button
              onClick={enterCompare}
              className="px-3 h-8 rounded-lg bg-brand text-white text-[12.5px] hover:opacity-90"
            >
              对比 {selectedIds.length} 个
            </button>
          )}
          {selectedIds.length > 0 && !compareRows && (
            <button
              onClick={() => setSelectedIds([])}
              className="px-3 h-8 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft"
            >
              清空选择 ({selectedIds.length})
            </button>
          )}
        </div>
      </header>

      {/* 统计带 + 筛选 */}
      <div className="bg-panel rounded-xl shadow-sm p-4 flex flex-col gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative">
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索名字 / 别名 / 简介"
              aria-label="搜索角色"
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
              { value: "all", label: "全部作品" },
              ...works.map((w) => ({ value: w.id, label: w.title })),
            ]}
            className="min-w-[140px]"
          />
          {worksError && (
            <span className="text-[11px] text-danger">作品列表没加载出来</span>
          )}

          <div className="flex items-center gap-1">
            {ROLE_FILTER.map((r) => {
              const active = roleType === r.id;
              const count = r.id === "all" ? shown : (stats[r.id] ?? 0);
              return (
                <button
                  key={r.id}
                  onClick={() => setRoleType(r.id)}
                  className={`px-2.5 h-7 rounded-full text-[11.5px] transition-colors flex items-center gap-1 ${
                    active
                      ? "bg-brand text-white"
                      : "bg-bg text-text-soft hover:bg-border"
                  }`}
                >
                  {r.label}
                  <span
                    className={`text-[10px] ${
                      active ? "opacity-80" : "text-text-mute"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
          <span className="ml-auto text-[11px] text-text-mute tabular-nums">
            {loading
              ? query
                ? "搜索中…"
                : "加载中…"
              : error
                ? ""
                : nextCursor
                  ? `已加载 ${shown} 个 · 还有更多`
                  : `共 ${shown} 个`}
          </span>
        </div>
        <div className="text-[11px] text-text-mute">
          点卡片选中 → 选 2-{MAX_COMPARE} 个进入「对比」；悬停卡片右上角可「编辑」或「复制到其它作品」。
        </div>
      </div>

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

      {compareRows ? (
        <CompareView rows={compareRows} onClose={() => setCompareRows(null)} />
      ) : items === null ? (
        <div className="bg-panel rounded-xl shadow-sm py-16 text-center text-[13px] text-text-mute">
          加载中…
        </div>
      ) : filtered.length === 0 ? (
        // 拉取失败时上方已有红条 + 重试，不要再叠一个"还没有角色"把错误说成空态
        error ? null : hasFilters ? (
          <NoMatchState onClear={clearFilters} />
        ) : (
          <EmptyState hasWorks={works.length > 0} firstWorkId={works[0]?.id} />
        )
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {filtered.map((it) => (
              <CharacterCard
                key={it.id}
                item={it}
                selected={selectedIds.includes(it.id)}
                dimmed={
                  selectedIds.length >= MAX_COMPARE &&
                  !selectedIds.includes(it.id)
                }
                onToggleSelect={() => toggleSelect(it.id)}
                onJump={() =>
                  router.push(`/characters?work=${it.workId}&active=${it.id}`)
                }
                onClone={() => {
                  setCloneTarget(it);
                  setCloneToWorkId("");
                  setCloneIncludeRels(false);
                }}
              />
            ))}
          </div>
          {nextCursor && (
            <div className="flex flex-col items-center gap-1.5">
              <button
                onClick={() => void loadMore()}
                disabled={loadingMore || loading}
                className="px-4 h-8 rounded-md text-[12.5px] bg-panel border border-border-soft text-text-soft hover:text-text hover:border-border disabled:opacity-50 transition-colors"
              >
                {loadingMore ? "加载中…" : "加载更多"}
              </button>
              <span className="text-[11px] text-text-mute tabular-nums">
                已加载 {shown} 个
              </span>
            </div>
          )}
        </>
      )}

      {/* 复制弹窗 */}
      {cloneTarget && (
        <CloneDialog
          target={cloneTarget}
          works={works}
          targetWorkId={cloneToWorkId}
          includeRelations={cloneIncludeRels}
          busy={cloneBusy}
          onTargetWorkChange={setCloneToWorkId}
          onIncludeRelationsChange={setCloneIncludeRels}
          onClose={() => !cloneBusy && setCloneTarget(null)}
          onConfirm={() => void handleClone()}
        />
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-lg bg-text/95 text-white text-[12.5px] shadow-xl flex items-center gap-3">
          <span>{toast.msg}</span>
          {toast.href && (
            <Link
              href={toast.href}
              className="underline underline-offset-2 hover:opacity-80"
            >
              {toast.hrefLabel ?? "查看"}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

// ============== 子组件 ==============

function CharacterCard({
  item,
  selected,
  dimmed,
  onToggleSelect,
  onJump,
  onClone,
}: {
  item: CrossWorkCharacterItem;
  selected: boolean;
  dimmed: boolean;
  onToggleSelect: () => void;
  onJump: () => void;
  onClone: () => void;
}) {
  const decor = ROLE_DECOR[item.roleType];
  return (
    <div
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
      className={`group bg-panel rounded-xl shadow-sm p-3 cursor-pointer transition-all relative focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
        selected ? "ring-2 ring-brand" : "hover:shadow-md"
      } ${dimmed ? "opacity-55" : ""}`}
    >
      {/* 头像 + 名字 */}
      <div className="flex items-center gap-3">
        <div
          className={`w-12 h-12 rounded-full bg-gradient-to-br ${decor.gradient} grid place-items-center text-white text-[18px] font-semibold shrink-0`}
        >
          {item.name[0]}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <span className="text-[13.5px] font-semibold text-text truncate">
              {item.name}
            </span>
            <ConsistencyDot status={item.consistencyStatus} />
          </div>
          <div className="text-[10.5px] text-text-mute truncate">
            <span
              className={`inline-block px-1.5 py-0.5 rounded mr-1 ${decor.tagColor}`}
            >
              {decor.label}
            </span>
            {item.aliases.length > 0 && `「${item.aliases[0]}」`}
          </div>
        </div>
      </div>

      {/* 简介 */}
      {item.intro && (
        <p className="mt-2.5 text-[12px] text-text-soft leading-relaxed line-clamp-2">
          {item.intro}
        </p>
      )}

      {/* meta */}
      <div className="mt-2.5 pt-2.5 border-t border-border-soft text-[11px] text-text-mute flex items-center gap-2">
        <span
          className="w-2 h-2 rounded-sm shrink-0"
          style={{ backgroundColor: item.workCoverColor }}
        />
        <span className="truncate flex-1">《{item.workTitle}》</span>
        <span>{item.appearances} 出场</span>
        {item.unresolvedIssueCount > 0 && (
          <span className="text-danger">{item.unresolvedIssueCount} 问题</span>
        )}
      </div>

      {/* 操作 */}
      <div
        className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
        style={{ opacity: selected ? 1 : undefined }}
      >
        <button
          onClick={(e) => {
            e.stopPropagation();
            onJump();
          }}
          title="去该作品的人物页编辑"
          className="px-2 h-6 rounded-md bg-bg/80 backdrop-blur hover:bg-border text-[11px] text-text-soft"
        >
          编辑
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onClone();
          }}
          title="复制到其它作品"
          className="px-2 h-6 rounded-md bg-bg/80 backdrop-blur hover:bg-border text-[11px] text-text-soft"
        >
          复制
        </button>
      </div>
    </div>
  );
}

function ConsistencyDot({
  status,
}: {
  status: CrossWorkCharacterItem["consistencyStatus"];
}) {
  if (status === "none") return null;
  const color =
    status === "danger"
      ? "bg-danger"
      : status === "warn"
        ? "bg-amber-400"
        : "bg-emerald-400";
  return (
    <span
      className={`w-2 h-2 rounded-full shrink-0 ${color}`}
      title={
        status === "ok"
          ? "无未解决问题"
          : status === "warn"
            ? "有中/低风险问题"
            : "有高风险一致性问题"
      }
    />
  );
}

function CloneDialog({
  target,
  works,
  targetWorkId,
  includeRelations,
  busy,
  onTargetWorkChange,
  onIncludeRelationsChange,
  onClose,
  onConfirm,
}: {
  target: CrossWorkCharacterItem;
  works: WorkSummary[];
  targetWorkId: string;
  includeRelations: boolean;
  busy: boolean;
  onTargetWorkChange: (v: string) => void;
  onIncludeRelationsChange: (v: boolean) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const candidates = works.filter((w) => w.id !== target.workId);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[440px] bg-panel rounded-xl shadow-xl p-5">
        <div className="text-[15px] font-semibold text-text mb-1">
          复制角色到其它作品
        </div>
        <div className="text-[12px] text-text-soft mb-4">
          将「{target.name}」作为模板复制到目标作品。新角色的弧光、出场记录、体检状态不会带过去。
        </div>
        <label className="block text-[11.5px] text-text-mute mb-1">
          目标作品
        </label>
        <Select
          value={targetWorkId}
          onChange={onTargetWorkChange}
          placeholder={
            candidates.length ? "— 选择作品 —" : "— 没有其它作品可选 —"
          }
          options={candidates.map((w) => ({ value: w.id, label: w.title }))}
          className="w-full"
        />
        <label className="mt-3 flex items-start gap-2 text-[12.5px] text-text-soft cursor-pointer select-none">
          <Checkbox
            checked={includeRelations}
            onChange={onIncludeRelationsChange}
            size="sm"
            className="mt-0.5"
          />
          <span>
            一并复制角色关系
            <span className="block text-[11px] text-text-mute">
              只复制以该角色为起点的关系，且目标作品里要有同名的另一端，否则跳过。
            </span>
          </span>
        </label>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={!targetWorkId || busy}
            className="px-4 h-9 rounded-lg bg-brand text-white text-[12.5px] hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "复制中…" : "确认复制"}
          </button>
        </div>
      </div>
    </div>
  );
}

function CompareView({
  rows,
  onClose,
}: {
  rows: CrossWorkCharacterItem[];
  onClose: () => void;
}) {
  const fields: Array<{ label: string; key: keyof CrossWorkCharacterItem }> = [
    { label: "类型", key: "roleType" },
    { label: "别名", key: "aliases" },
    { label: "简介", key: "intro" },
    { label: "欲望", key: "desire" },
    { label: "缺陷", key: "flaw" },
    { label: "弧光", key: "arc" },
    { label: "出场", key: "appearances" },
  ];
  return (
    <div className="bg-panel rounded-xl shadow-sm overflow-hidden">
      <header className="px-4 h-12 flex items-center gap-2 border-b border-border-soft">
        <div className="text-[13px] font-medium text-text flex-1">
          角色对比 · {rows.length} 个
        </div>
        <button
          onClick={onClose}
          className="px-3 h-7 rounded-md bg-bg hover:bg-border text-[11.5px] text-text-soft"
        >
          返回卡片
        </button>
      </header>
      <div className="overflow-auto max-h-[600px]">
        <table className="w-full text-[12.5px]">
          <thead className="sticky top-0 bg-panel z-10">
            <tr className="border-b border-border-soft">
              <th className="text-left p-3 text-[11.5px] text-text-mute font-medium w-[100px]">
                字段
              </th>
              {rows.map((r) => {
                const decor = ROLE_DECOR[r.roleType];
                return (
                  <th key={r.id} className="text-left p-3 align-top">
                    <div className="flex items-center gap-2">
                      <div
                        className={`w-8 h-8 rounded-full bg-gradient-to-br ${decor.gradient} grid place-items-center text-white text-[12px] font-semibold shrink-0`}
                      >
                        {r.name[0]}
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-text truncate">
                          {r.name}
                        </div>
                        <div className="text-[10.5px] text-text-mute truncate">
                          《{r.workTitle}》
                        </div>
                      </div>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <tr key={f.key} className="border-b border-border-soft">
                <td className="p-3 text-[11px] text-text-mute font-medium align-top">
                  {f.label}
                </td>
                {rows.map((r) => {
                  const v = r[f.key];
                  return (
                    <td
                      key={r.id}
                      className="p-3 align-top text-text-soft leading-relaxed"
                    >
                      {Array.isArray(v)
                        ? v.length > 0
                          ? v.join(" / ")
                          : "—"
                        : v == null || v === ""
                          ? "—"
                          : String(v)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function EmptyState({
  hasWorks,
  firstWorkId,
}: {
  hasWorks: boolean;
  firstWorkId?: string;
}) {
  return (
    <div className="bg-panel rounded-xl shadow-sm py-16 text-center">
      <div className="text-[14px] text-text-soft mb-1">还没有角色</div>
      <p className="text-[12px] text-text-mute leading-relaxed max-w-[420px] mx-auto mb-4">
        在某个作品里创建角色，或者通过创建引导自动生成，所有作品的角色都会汇总到这里。
      </p>
      <Link
        href={hasWorks && firstWorkId ? `/characters?work=${firstWorkId}` : "/works/new"}
        className="inline-flex items-center px-4 h-8 rounded-md text-[12.5px] bg-brand text-white hover:opacity-90 transition-opacity"
      >
        {hasWorks ? "去创建角色" : "先新建一部作品"}
      </Link>
    </div>
  );
}

function NoMatchState({ onClear }: { onClear: () => void }) {
  return (
    <div className="bg-panel rounded-xl shadow-sm py-16 text-center">
      <div className="text-[14px] text-text-soft mb-1">没有匹配的角色</div>
      <p className="text-[12px] text-text-mute leading-relaxed mb-4">
        换个关键词，或者放宽角色类型筛选。
      </p>
      <button
        onClick={onClear}
        className="px-4 h-8 rounded-md text-[12.5px] bg-bg border border-border-soft text-text-soft hover:text-text hover:border-border transition-colors"
      >
        清除全部筛选
      </button>
    </div>
  );
}
