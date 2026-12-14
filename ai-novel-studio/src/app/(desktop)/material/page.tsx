"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconBookmark,
  IconClose,
  IconImage,
  IconLayers,
  IconQuote,
  IconTarget,
  IconTrash,
} from "@/components/icons";
import { Select } from "@/components/ui/select";
import {
  apiMaterials,
  type MaterialItemDTO,
  type MaterialKind,
  type MaterialListQuery,
  type WorkSummary,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { useWorkOptions } from "@/lib/hooks/useWorkOptions";

const ALL: "all" = "all";
const PAGE_SIZE = 30;
/** 搜索防抖：与 ⌘K 全局搜索面板保持一致 */
const SEARCH_DEBOUNCE_MS = 300;

type KindMeta = {
  label: string;
  desc: string;
  Icon: React.FC<React.SVGProps<SVGSVGElement>>;
  iconBg: string;
  iconFg: string;
  cardBg: string;
};

const KIND_META: Record<MaterialKind, KindMeta> = {
  scene: {
    label: "场景",
    desc: "可复用的环境 / 氛围 / 地点描写",
    Icon: IconImage,
    iconBg: "bg-emerald-100",
    iconFg: "text-emerald-700",
    cardBg: "bg-gradient-to-br from-emerald-50/60 via-white to-white",
  },
  prop: {
    label: "道具",
    desc: "兵器、灵兽、信物等可携带的道具",
    Icon: IconTarget,
    iconBg: "bg-amber-100",
    iconFg: "text-amber-700",
    cardBg: "bg-gradient-to-br from-amber-50/60 via-white to-white",
  },
  dialog: {
    label: "台词模板",
    desc: "经典对白、独白、固定句式",
    Icon: IconQuote,
    iconBg: "bg-sky-100",
    iconFg: "text-sky-700",
    cardBg: "bg-gradient-to-br from-sky-50/60 via-white to-white",
  },
};

const KIND_ORDER: MaterialKind[] = ["scene", "prop", "dialog"];

export default function MaterialPage() {
  const [items, setItems] = useState<MaterialItemDTO[] | null>(null);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const { works, error: worksError } = useWorkOptions();
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [workId, setWorkId] = useState<string>(ALL);
  const [kind, setKind] = useState<"all" | MaterialKind>(ALL);
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<MaterialItemDTO | null>(null);
  const [pendingDelete, setPendingDelete] = useState<MaterialItemDTO | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);

  // 请求序号：输入变化会连发多个请求，先发的慢响应不能覆盖后发的快响应
  const reqSeq = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    // 不清上一个 timer 的话，连续两次操作时第二条 toast 会被前一个 timer 提前吞掉
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = setTimeout(() => setToast(null), 2200);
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

  const baseQuery = useCallback(
    (): MaterialListQuery => ({
      workId: workId === ALL ? undefined : workId,
      kind: kind === ALL ? undefined : kind,
      pinnedOnly,
      q: query || undefined,
      limit: PAGE_SIZE,
    }),
    [workId, kind, pinnedOnly, query],
  );

  const reload = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setError(null);
    try {
      const list = await apiMaterials.list(baseQuery());
      if (seq !== reqSeq.current) return;
      setItems(list.items);
      setTotal(list.total);
      setNextCursor(list.nextCursor);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setError(formatApiError(e, { fallback: "素材列表加载失败" }));
      setItems([]);
      setTotal(0);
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
      const list = await apiMaterials.list({
        ...baseQuery(),
        cursor: nextCursor,
      });
      if (seq !== reqSeq.current) return;
      // 后端游标只编码 createdAt_id，排序却是「置顶优先」，
      // 早于分页边界的置顶项会在下一页再出现一次，按 id 去重
      setItems((prev) => {
        const seen = new Set((prev ?? []).map((i) => i.id));
        return [...(prev ?? []), ...list.items.filter((i) => !seen.has(i.id))];
      });
      setTotal(list.total);
      setNextCursor(list.nextCursor);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      showToast(formatApiError(e, { fallback: "加载更多失败" }));
    } finally {
      // 无条件释放：被重载作废时若不释放，按钮会永久停在禁用态
      setLoadingMore(false);
    }
  }, [baseQuery, nextCursor, loadingMore, loading, showToast]);

  const grouped = useMemo(() => {
    const map = new Map<MaterialKind, MaterialItemDTO[]>();
    for (const k of KIND_ORDER) map.set(k, []);
    for (const it of items ?? []) map.get(it.kind)?.push(it);
    return map;
  }, [items]);

  const hasFilters =
    query.length > 0 || workId !== ALL || kind !== ALL || pinnedOnly;

  const clearFilters = () => {
    setKeyword("");
    setWorkId(ALL);
    setKind(ALL);
    setPinnedOnly(false);
  };

  const togglePin = async (it: MaterialItemDTO) => {
    try {
      await apiMaterials.update(it.id, { pinned: !it.pinned });
      showToast(it.pinned ? "已取消置顶" : "已置顶");
      await reload();
    } catch (e) {
      showToast(formatApiError(e, { fallback: "操作失败" }));
    }
  };

  const copyContent = async (it: MaterialItemDTO) => {
    try {
      await navigator.clipboard.writeText(it.content || it.title);
      showToast("已复制到剪贴板");
    } catch {
      showToast("浏览器拒绝了剪贴板访问");
    }
  };

  const confirmRemove = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await apiMaterials.remove(pendingDelete.id);
      setPendingDelete(null);
      showToast("已删除");
      await reload();
    } catch (e) {
      showToast(formatApiError(e, { fallback: "删除失败" }));
    } finally {
      setDeleting(false);
    }
  };

  const shown = items?.length ?? 0;

  return (
    // 桌面壳已经提供了滚动容器与内边距，这里跟 /people /worldview 一样用卡片式布局，
    // 不要再套一层 h-full 的"App 外壳"
    <div className="flex flex-col gap-4 min-h-0">
      <header className="flex items-center gap-3">
        <div className="w-10 h-10 grid place-items-center rounded-lg bg-emerald-100 text-emerald-700">
          <IconLayers width={20} height={20} />
        </div>
        <div className="flex-1">
          <h1 className="text-[18px] font-semibold text-text">素材库</h1>
          <p className="text-[12.5px] text-text-mute">
            跨作品复用的场景、道具、台词模板。绑定作品的素材会在该作品 AI 续写时作为笔法参考；不绑作品的全局素材置顶后才会用于所有作品
          </p>
        </div>
        <button
          onClick={() => setCreating(true)}
          className="px-3 h-8 rounded-lg text-[12.5px] bg-brand text-white hover:opacity-90 transition-opacity"
        >
          + 添加素材
        </button>
      </header>

      <div className="bg-panel rounded-xl shadow-sm px-4 py-3 flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px] max-w-[280px]">
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索标题 / 内容 / 标签…"
            aria-label="搜索素材"
            className="w-full h-8 pl-3 pr-7 rounded-lg text-[12.5px] bg-bg border border-border-soft outline-none focus:border-brand transition-colors"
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
            { value: "global", label: "跨作品（全局）" },
            ...works.map((w) => ({ value: w.id, label: w.title })),
          ]}
          size="sm"
          className="min-w-[140px]"
        />
        <Select
          value={kind}
          onChange={(v) => setKind(v as "all" | MaterialKind)}
          options={[
            { value: ALL, label: "全部类型" },
            ...KIND_ORDER.map((k) => ({
              value: k,
              label: KIND_META[k].label,
            })),
          ]}
          size="sm"
          className="min-w-[120px]"
        />
        <button
          onClick={() => setPinnedOnly((v) => !v)}
          className={`h-7 px-3 inline-flex items-center gap-1.5 rounded-md text-[12px] transition-colors ${
            pinnedOnly
              ? "bg-amber-100 text-amber-700"
              : "bg-bg border border-border-soft text-text-soft hover:bg-border"
          }`}
        >
          <IconBookmark
            width={12}
            height={12}
            fill={pinnedOnly ? "currentColor" : "none"}
          />
          仅置顶
        </button>
        <div className="flex-1" />
        {worksError && (
          <span className="text-[11px] text-danger">作品列表没加载出来</span>
        )}
        <span className="text-[11px] text-text-mute tabular-nums">
          {loading
            ? query
              ? "搜索中…"
              : "加载中…"
            : error
              ? ""
              : shown < total
                ? `已显示 ${shown} / 共 ${total} 条`
                : `共 ${total} 条`}
        </span>
      </div>

      <div>
        {error && (
          <div className="mb-4 p-3 rounded-md bg-rose-50 border border-rose-200 text-[12px] text-rose-700 flex items-center gap-3">
            <span className="flex-1">{error}</span>
            <button
              onClick={() => void reload()}
              className="px-2.5 h-7 rounded-md bg-panel text-[11.5px] text-text-soft hover:text-text"
            >
              重试
            </button>
          </div>
        )}
        {!items ? (
          <div className="text-[12.5px] text-text-mute py-12 text-center">
            加载中…
          </div>
        ) : shown === 0 ? (
          // 拉取失败时上方已有红条，不要再叠一个"还没有素材"把错误说成空态
          error ? null : hasFilters ? (
            <NoMatchState onClear={clearFilters} />
          ) : (
            <EmptyState onCreate={() => setCreating(true)} />
          )
        ) : (
          <div className="space-y-7">
            {KIND_ORDER.map((k) => {
              const list = grouped.get(k) ?? [];
              if (list.length === 0) return null;
              const meta = KIND_META[k];
              const Icon = meta.Icon;
              return (
                <section key={k}>
                  <div className="flex items-center gap-2.5 mb-3">
                    <span
                      className={`w-6 h-6 inline-flex items-center justify-center rounded-md ${meta.iconBg} ${meta.iconFg}`}
                    >
                      <Icon width={14} height={14} />
                    </span>
                    <span className="text-[13px] font-semibold text-text">
                      {meta.label}
                    </span>
                    <span className="px-1.5 h-[18px] inline-flex items-center rounded text-[10.5px] tabular-nums bg-border/60 text-text-soft">
                      {list.length}
                    </span>
                    <span className="text-[11.5px] text-text-mute">
                      {meta.desc}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                    {list.map((it) => (
                      <MaterialCard
                        key={it.id}
                        item={it}
                        onPin={() => togglePin(it)}
                        onCopy={() => copyContent(it)}
                        onEdit={() => setEditing(it)}
                        onRemove={() => setPendingDelete(it)}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
            {nextCursor && (
              <div className="pt-1 flex flex-col items-center gap-1.5">
                <button
                  onClick={() => void loadMore()}
                  disabled={loadingMore || loading}
                  className="px-4 h-8 rounded-md text-[12.5px] bg-panel border border-border-soft text-text-soft hover:text-text hover:border-border disabled:opacity-50 transition-colors"
                >
                  {loadingMore ? "加载中…" : "加载更多"}
                </button>
                <span className="text-[11px] text-text-mute tabular-nums">
                  已显示 {shown} / 共 {total} 条
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {creating && (
        <EditDialog
          works={works}
          onClose={() => setCreating(false)}
          onSaved={async () => {
            setCreating(false);
            showToast("已添加");
            await reload();
          }}
        />
      )}
      {editing && (
        <EditDialog
          works={works}
          item={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            showToast("已保存");
            await reload();
          }}
        />
      )}
      {pendingDelete && (
        <ConfirmDialog
          title="删除这条素材？"
          desc={`「${pendingDelete.title}」将被永久删除，无法恢复。`}
          confirmText="删除"
          busy={deleting}
          onCancel={() => !deleting && setPendingDelete(null)}
          onConfirm={() => void confirmRemove()}
        />
      )}
      {toast && (
        <div className="fixed bottom-6 right-6 px-4 h-9 inline-flex items-center rounded-md bg-text text-bg text-[12.5px] shadow-lg z-[60]">
          {toast}
        </div>
      )}
    </div>
  );
}

// ============================================================================
function MaterialCard({
  item,
  onPin,
  onCopy,
  onEdit,
  onRemove,
}: {
  item: MaterialItemDTO;
  onPin: () => void;
  onCopy: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const meta = KIND_META[item.kind];
  const Icon = meta.Icon;
  return (
    <div
      role="button"
      tabIndex={0}
      className={`pastel-card group relative rounded-lg border border-border-soft ${meta.cardBg} p-3.5 hover:shadow-sm hover:-translate-y-px hover:border-border transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand`}
      onClick={() => {
        // 想选一段正文复制走的时候，松开鼠标不该弹出编辑弹窗
        if (window.getSelection()?.toString()) return;
        onEdit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onEdit();
        }
      }}
    >
      <div className="flex items-start gap-2.5 mb-2">
        <span
          className={`shrink-0 mt-0.5 w-7 h-7 inline-flex items-center justify-center rounded-md ${meta.iconBg} ${meta.iconFg}`}
        >
          <Icon width={14} height={14} />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[13.5px] font-semibold text-text leading-tight truncate">
              {item.title}
            </span>
            {item.pinned && (
              <IconBookmark
                width={12}
                height={12}
                fill="currentColor"
                className="shrink-0 text-amber-500"
              />
            )}
          </div>
          <div className="text-[10.5px] text-text-mute mt-0.5">
            {meta.label}
            {item.workTitle ? ` · ${item.workTitle}` : " · 全局"}
            {item.usageCount > 0 && (
              <span title="AI 续写时把这条素材注入 prompt 的次数">
                {` · 被 AI 引用 ${item.usageCount} 次`}
              </span>
            )}
          </div>
        </div>
        <div
          className="shrink-0 inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={onCopy}
            className="px-1.5 h-6 inline-flex items-center rounded text-[10.5px] hover:bg-panel text-text-mute hover:text-text"
            title="复制正文到剪贴板"
          >
            复制
          </button>
          <button
            onClick={onPin}
            className={`w-6 h-6 inline-flex items-center justify-center rounded hover:bg-panel ${
              item.pinned ? "text-amber-500" : "text-text-mute"
            }`}
            title={item.pinned ? "取消置顶" : "置顶"}
          >
            <IconBookmark
              width={12}
              height={12}
              fill={item.pinned ? "currentColor" : "none"}
            />
          </button>
          <button
            onClick={onRemove}
            className="w-6 h-6 inline-flex items-center justify-center rounded hover:bg-panel text-text-mute hover:text-rose-600"
            title="删除"
          >
            <IconTrash width={12} height={12} />
          </button>
        </div>
      </div>
      <p className="text-[12px] text-text-soft leading-relaxed line-clamp-3 pl-9">
        {item.content || (
          <span className="text-text-mute italic">（暂无内容）</span>
        )}
      </p>
      {item.tags.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2 pl-9">
          {item.tags.slice(0, 4).map((t) => (
            <span
              key={t}
              className="px-1.5 h-[18px] inline-flex items-center rounded text-[10px] bg-panel/70 text-text-mute border border-border-soft/60"
            >
              {t}
            </span>
          ))}
          {item.tags.length > 4 && (
            <span className="text-[10px] text-text-mute leading-[18px]">
              +{item.tags.length - 4}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================================
function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="py-16 text-center">
      <div className="w-12 h-12 mx-auto mb-3 inline-flex items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
        <IconLayers width={22} height={22} />
      </div>
      <div className="text-[14px] text-text mb-1">还没有素材</div>
      <div className="text-[12px] text-text-mute mb-4">
        把可复用的场景描写、道具设定、经典台词存到这里，跨作品反复使用。
      </div>
      <button
        onClick={onCreate}
        className="px-4 h-8 rounded-md text-[12.5px] bg-brand text-white hover:bg-brand/90 transition-colors"
      >
        + 添加第一条素材
      </button>
    </div>
  );
}

function NoMatchState({ onClear }: { onClear: () => void }) {
  return (
    <div className="py-16 text-center">
      <div className="text-[14px] text-text mb-1">没有匹配的素材</div>
      <div className="text-[12px] text-text-mute mb-4">
        换个关键词，或者放宽作品 / 类型筛选。
      </div>
      <button
        onClick={onClear}
        className="px-4 h-8 rounded-md text-[12.5px] bg-panel border border-border-soft text-text-soft hover:text-text hover:border-border transition-colors"
      >
        清除全部筛选
      </button>
    </div>
  );
}

// ============================================================================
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
      className="fixed inset-0 z-[55] bg-black/30 flex items-center justify-center"
      onClick={onCancel}
    >
      <div
        className="w-[360px] bg-panel rounded-lg shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-4 pb-3">
          <div className="text-[13.5px] font-medium text-text mb-1">
            {title}
          </div>
          <div className="text-[12px] text-text-mute leading-relaxed">
            {desc}
          </div>
        </div>
        <div className="px-5 h-12 flex items-center justify-end gap-2 border-t border-border-soft">
          <button
            onClick={onCancel}
            disabled={busy}
            className="px-3 h-7 rounded-md text-[12px] text-text-soft hover:bg-bg disabled:opacity-50"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className="px-4 h-7 rounded-md text-[12px] bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
          >
            {busy ? "删除中…" : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
function EditDialog({
  works,
  item,
  onClose,
  onSaved,
}: {
  works: WorkSummary[];
  item?: MaterialItemDTO;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = !!item;
  const initial = {
    kind: item?.kind ?? ("scene" as MaterialKind),
    title: item?.title ?? "",
    content: item?.content ?? "",
    tags: item?.tags.join(" ") ?? "",
    workId: item?.workId ?? "global",
  };
  const [kind, setKind] = useState<MaterialKind>(initial.kind);
  const [title, setTitle] = useState(initial.title);
  const [content, setContent] = useState(initial.content);
  const [tags, setTags] = useState<string>(initial.tags);
  const [workId, setWorkId] = useState<string>(initial.workId);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const dirty =
    kind !== initial.kind ||
    title !== initial.title ||
    content !== initial.content ||
    tags !== initial.tags ||
    workId !== initial.workId;

  // 点遮罩 / Esc 都走这里：改过内容就先确认，别一次误点丢掉整段输入
  const requestClose = useCallback(() => {
    if (saving) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [saving, dirty, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClose]);

  const submit = async () => {
    if (!title.trim()) {
      setErr("标题不能为空");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      // 去重：渲染时 key={tag}，重复标签会撞 React key
      const tagArr = Array.from(
        new Set(
          tags
            .split(/[\s,，]+/)
            .map((t) => t.trim().replace(/^#/, "").slice(0, 20))
            .filter(Boolean),
        ),
      );
      const wId = workId === "global" ? null : workId;
      if (isEdit) {
        await apiMaterials.update(item!.id, {
          kind,
          title: title.trim(),
          content,
          tags: tagArr,
          workId: wId,
        });
      } else {
        await apiMaterials.create({
          kind,
          title: title.trim(),
          content,
          tags: tagArr,
          workId: wId,
        });
      }
      onSaved();
    } catch (e) {
      setErr(formatApiError(e, { fallback: "保存失败" }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center"
      onClick={requestClose}
    >
      <div
        className="w-[480px] max-h-[80vh] bg-panel rounded-lg shadow-xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 h-12 flex items-center border-b border-border-soft">
          <div className="text-[14px] font-medium text-text">
            {isEdit ? "编辑素材" : "添加素材"}
          </div>
          <div className="flex-1" />
          <button
            onClick={requestClose}
            className="text-text-mute hover:text-text text-[14px]"
          >
            ✕
          </button>
        </div>
        <div className="flex-1 px-5 py-4 space-y-3 overflow-y-auto">
          <Field label="类型">
            <Select
              value={kind}
              onChange={(v) => setKind(v as MaterialKind)}
              options={KIND_ORDER.map((k) => ({
                value: k,
                label: KIND_META[k].label,
                hint: KIND_META[k].desc,
              }))}
              size="sm"
              className="w-full"
            />
          </Field>
          <Field label="归属作品">
            <Select
              value={workId}
              onChange={setWorkId}
              options={[
                { value: "global", label: "跨作品（全局）" },
                ...works.map((w) => ({ value: w.id, label: w.title })),
              ]}
              size="sm"
              className="w-full"
            />
          </Field>
          {/* maxLength 与后端的 slice 上限对齐：否则超长内容会被静默截断且返回 200 */}
          <Field label="标题">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="一句话概括素材"
              maxLength={200}
              className="w-full h-8 px-3 rounded-md text-[12.5px] bg-bg border border-border-soft outline-none focus:border-brand"
              autoFocus
            />
          </Field>
          <Field
            label={
              content.length > 4500
                ? `内容（${content.length} / 5000）`
                : "内容"
            }
          >
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="素材正文，可以是场景描写、道具设定、台词模板…"
              rows={8}
              maxLength={5000}
              className="w-full px-3 py-2 rounded-md text-[12.5px] bg-bg border border-border-soft outline-none focus:border-brand resize-y leading-relaxed"
            />
          </Field>
          <Field label="标签（空格 / 逗号分隔）">
            <input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="夜景 江湖 客栈"
              className="w-full h-8 px-3 rounded-md text-[12.5px] bg-bg border border-border-soft outline-none focus:border-brand"
            />
          </Field>
          {err && (
            <div className="text-[11.5px] text-rose-600 bg-rose-50 px-3 py-1.5 rounded">
              {err}
            </div>
          )}
        </div>
        {confirmDiscard ? (
          <div className="px-5 h-12 flex items-center gap-2 border-t border-border-soft bg-amber-50">
            <span className="flex-1 text-[11.5px] text-amber-800">
              有未保存的修改，确定放弃吗？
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
          <div className="px-5 h-12 flex items-center justify-end gap-2 border-t border-border-soft">
            <button
              onClick={requestClose}
              disabled={saving}
              className="px-3 h-7 rounded-md text-[12px] text-text-soft hover:bg-bg disabled:opacity-50"
            >
              取消
            </button>
            <button
              onClick={submit}
              disabled={saving}
              className="px-4 h-7 rounded-md text-[12px] bg-brand text-white hover:bg-brand/90 disabled:opacity-50"
            >
              {saving ? "保存中…" : isEdit ? "保存" : "添加"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="text-[11px] text-text-mute mb-1">{label}</div>
      {children}
    </div>
  );
}
