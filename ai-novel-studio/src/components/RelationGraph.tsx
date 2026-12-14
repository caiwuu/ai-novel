"use client";

/**
 * C4.3-C4.5 人物关系图（/compose 中栏）。
 *
 * 角色数没有上限（长篇 20-40 个是常态），所以可读性不能靠"调布局参数"来保证。
 * 这里的做法是：矢量空间按人数撑开（保证不重叠），再给三个逃生口——
 * 缩放 + 拖拽、聚焦单个角色只看它的一跳邻居、以及整体切换成列表视图。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  apiRelations,
  type CharacterRelationDTO,
  type CharacterSummary,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { ROLE_DECOR } from "@/lib/format";
import { Select } from "@/components/ui/select";
import { isComposingEnter } from "@/lib/ime";

/**
 * 关系类型是自由文本（1-20 字），这里只是按关键词归到几种颜色。
 * 之前只认 6 个写死的词，作者自己填「师徒」「杀父之仇」一律是灰色「其它」，
 * 加上输入框弹出的建议列表，看起来就像只能选这 6 个。
 */
const REL_KINDS: Array<{ label: string; color: string; re: RegExp }> = [
  { label: "敌对 / 仇", color: "#ef4444", re: /敌|仇|恨|对立|追杀|被追|宿敌|对手/ },
  { label: "爱慕", color: "#ec4899", re: /爱|恋|情|夫|妻|婚|倾心|心上/ },
  { label: "亲人", color: "#0ea5e9", re: /父|母|兄|弟|姐|妹|儿|女|亲|养|祖|叔|姑|舅/ },
  { label: "师徒 / 恩", color: "#8b5cf6", re: /师|徒|恩|救|思念|牵挂/ },
  { label: "盟友", color: "#22c55e", re: /盟|友|伙|伴|同门|搭档|知己|主仆|部下|下属/ },
  { label: "利用 / 交易", color: "#f59e0b", re: /利用|交易|把柄|要挟|收买|棋子|债|欠/ },
];
const DEFAULT_EDGE = "#94a3b8";
function relColor(type: string): string {
  return REL_KINDS.find((k) => k.re.test(type))?.color ?? DEFAULT_EDGE;
}
const REL_SUGGESTIONS = [
  "敌对", "宿仇", "爱慕", "暗恋", "夫妻", "父女", "兄弟", "师徒",
  "同门", "盟友", "知己", "主仆", "利用", "要挟", "救命之恩", "欠债",
];

const ROLE_NODE_COLOR: Record<string, string> = {
  hero: "#6c5ce7",
  heroine: "#ec4899",
  villain: "#ef4444",
  ally: "#3b82f6",
  mystery: "#64748b",
  other: "#94a3b8",
};

/** 与后端 `createRelation` 的 1-20 字校验对齐 */
const TYPE_MAX = 20;
/** 超过这么多角色时默认落到列表视图：环形图再怎么撑也不适合一屏读完 */
const LIST_DEFAULT_THRESHOLD = 16;
/** 边多到这个数以上时默认收起标签，只在 hover 时显示，否则中点处必然糊成一团 */
const LABEL_AUTO_HIDE_EDGES = 12;

const ZOOM_MIN = 0.6;
const ZOOM_MAX = 3;

type ViewMode = "graph" | "list";

interface Props {
  workId: string;
  characters: CharacterSummary[];
}

export function RelationGraph({ workId, characters }: Props) {
  const router = useRouter();
  const [relations, setRelations] = useState<CharacterRelationDTO[] | null>(
    null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  // 添加表单
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [relType, setRelType] = useState("");
  const [hidden, setHidden] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // 删除：破坏性操作先行内确认，再带 pending 态执行
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // 视图逃生口
  const [pickedView, setPickedView] = useState<ViewMode | null>(null);
  const [focusId, setFocusId] = useState("");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [labelPref, setLabelPref] = useState<boolean | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{
    px: number;
    py: number;
    ox: number;
    oy: number;
    moved: boolean;
  } | null>(null);
  // 拖拽结束时浏览器还会补一次 click，不拦住就会误跳到角色详情
  const suppressClickRef = useRef(false);

  // 调用方按 workId 传 key，切作品时整个组件重挂载：
  // 聚焦目标 / 缩放 / 视图偏好都属于上一部作品，留下来只会让图空成一片
  useEffect(() => {
    let alive = true;
    apiRelations
      .list(workId)
      .then((rs) => {
        if (alive) setRelations(rs);
      })
      .catch((e) => {
        if (alive) {
          setLoadError(formatApiError(e, { fallback: "人物关系加载失败" }));
        }
      });
    return () => {
      alive = false;
    };
  }, [workId, reloadTick]);

  const retryLoad = () => {
    setLoadError(null);
    setRelations(null);
    setReloadTick((t) => t + 1);
  };

  const addRelation = async () => {
    const type = relType.trim();
    if (!fromId || !toId || !type || submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const created = await apiRelations.create(workId, {
        fromId,
        toId,
        type,
        visible: !hidden,
      });
      setRelations((rs) => [...(rs ?? []), created]);
      setRelType("");
      setHidden(false);
    } catch (e) {
      setFormError(formatApiError(e, { fallback: "添加关系失败" }));
    } finally {
      setSubmitting(false);
    }
  };

  const removeRelation = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    setFormError(null);
    try {
      await apiRelations.remove(id);
      setRelations((rs) => rs?.filter((r) => r.id !== id) ?? rs);
      setPendingDelete(null);
    } catch (e) {
      setFormError(formatApiError(e, { fallback: "删除关系失败" }));
    } finally {
      setDeletingId(null);
    }
  };

  const openCharacter = (id: string) => {
    if (suppressClickRef.current) return;
    router.push(`/characters?work=${workId}&active=${id}`);
  };

  const view: ViewMode =
    pickedView ??
    (characters.length > LIST_DEFAULT_THRESHOLD ? "list" : "graph");

  /** 聚焦模式下只保留目标角色与它的一跳邻居 */
  const visible = useMemo(() => {
    if (!focusId) return characters;
    const keep = new Set<string>([focusId]);
    (relations ?? []).forEach((r) => {
      if (r.fromId === focusId) keep.add(r.toId);
      if (r.toId === focusId) keep.add(r.fromId);
    });
    return characters.filter((c) => keep.has(c.id));
  }, [characters, relations, focusId]);

  // ---- 布局：中心 + 环形均布，半径随人数撑开 ----
  const layout = useMemo(() => {
    const center =
      (focusId ? visible.find((c) => c.id === focusId) : undefined) ??
      visible.find((c) => c.roleType === "hero") ??
      visible.find((c) => c.roleType === "heroine");
    const ring = visible.filter((c) => c.id !== center?.id);
    // 相邻节点至少留 46px 弧距，名字才不会互相压住。人多就把圆撑大，
    // 而不是把字缩小——缩放/拖拽负责把细节还给用户。
    const R = Math.max(108, (ring.length * 46) / (2 * Math.PI));
    const W = Math.round((R + 54) * 2);
    const H = Math.round((R + 54) * 2);
    const cx = W / 2;
    const cy = H / 2;
    const pos = new Map<string, { x: number; y: number }>();
    if (center) pos.set(center.id, { x: cx, y: cy });
    ring.forEach((c, i) => {
      const angle = (2 * Math.PI * i) / Math.max(1, ring.length) - Math.PI / 2;
      pos.set(c.id, { x: cx + R * Math.cos(angle), y: cy + R * Math.sin(angle) });
    });
    return { W, H, cx, cy, pos, centerId: center?.id ?? null };
  }, [visible, focusId]);

  /** 同一对角色的多条关系（含反向）要按序号错开，否则线与标签完全重合 */
  const edges = useMemo(() => {
    const rows = (relations ?? []).filter(
      (r) => layout.pos.has(r.fromId) && layout.pos.has(r.toId),
    );
    const keyOf = (r: CharacterRelationDTO) =>
      [r.fromId, r.toId].slice().sort().join("|");
    const total = new Map<string, number>();
    rows.forEach((r) => {
      const k = keyOf(r);
      total.set(k, (total.get(k) ?? 0) + 1);
    });
    const used = new Map<string, number>();
    return rows.map((r) => {
      const k = keyOf(r);
      const slot = used.get(k) ?? 0;
      used.set(k, slot + 1);
      const offset = (slot - ((total.get(k) ?? 1) - 1) / 2) * 30;
      const a = layout.pos.get(r.fromId)!;
      const b = layout.pos.get(r.toId)!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ctrl = {
        x: (a.x + b.x) / 2 + (-dy / len) * offset,
        y: (a.y + b.y) / 2 + (dx / len) * offset,
      };
      return {
        rel: r,
        d: `M${a.x},${a.y} Q${ctrl.x},${ctrl.y} ${b.x},${b.y}`,
        // 二次贝塞尔 t=0.5 处
        lx: (a.x + 2 * ctrl.x + b.x) / 4,
        ly: (a.y + 2 * ctrl.y + b.y) / 4,
        color: relColor(r.type),
      };
    });
  }, [relations, layout]);

  const showLabels = labelPref ?? edges.length <= LABEL_AUTO_HIDE_EDGES;

  const charOptions = characters.map((c) => ({ value: c.id, label: c.name }));

  // 刻意不用 setPointerCapture：捕获后 pointerup 会改投到 svg 上，
  // click 只会派发到 pointerdown/up 的共同祖先，节点自己的 onClick 就永远不触发了。
  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    dragRef.current = {
      px: e.clientX,
      py: e.clientY,
      ox: pan.x,
      oy: pan.y,
      moved: false,
    };
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const rect = svgRef.current?.getBoundingClientRect();
    // 屏幕像素换算回 viewBox 坐标，否则缩得越小拖得越"重"
    const k = rect && rect.width > 0 ? layout.W / rect.width : 1;
    if (!d.moved && Math.hypot(e.clientX - d.px, e.clientY - d.py) > 4) {
      d.moved = true;
    }
    if (d.moved) {
      setPan({
        x: d.ox + (e.clientX - d.px) * k,
        y: d.oy + (e.clientY - d.py) * k,
      });
    }
  };
  const endDrag = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.moved) {
      // 拖完浏览器还会补一次 click，不拦住就会误跳到某个角色详情
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
  };

  const resetViewport = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  if (characters.length === 0) {
    return (
      <p className="text-[12px] text-text-mute py-6 text-center">
        还没有角色。先在「构思 → 人物」创建角色，再回来编织关系网。
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* 视图与聚焦控制 */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <div className="flex items-center gap-0.5 p-0.5 bg-bg rounded-md">
          {(
            [
              { key: "graph", label: "关系图" },
              { key: "list", label: "列表" },
            ] as const
          ).map((v) => (
            <button
              key={v.key}
              onClick={() => setPickedView(v.key)}
              className={`px-2 h-6 text-[11.5px] rounded transition-colors ${
                view === v.key
                  ? "bg-panel text-brand font-medium shadow-sm"
                  : "text-text-soft hover:text-text"
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <Select
          value={focusId}
          onChange={(v) => {
            setFocusId(v);
            resetViewport();
          }}
          options={[{ value: "", label: "全部角色" }, ...charOptions]}
          className="min-w-[104px]"
        />
        {focusId && (
          <span className="text-[10.5px] text-text-mute">
            只看 TA 的直接关系
          </span>
        )}
        {view === "graph" && (
          <div className="ml-auto flex items-center gap-1">
            <label className="flex items-center gap-1 text-[10.5px] text-text-mute cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showLabels}
                onChange={(e) => setLabelPref(e.target.checked)}
                className="h-3 w-3 accent-brand"
              />
              标签
            </label>
            <ZoomButton
              label="缩小"
              onClick={() => setZoom((z) => Math.max(ZOOM_MIN, z - 0.25))}
              disabled={zoom <= ZOOM_MIN}
            >
              −
            </ZoomButton>
            <ZoomButton
              label="放大"
              onClick={() => setZoom((z) => Math.min(ZOOM_MAX, z + 0.25))}
              disabled={zoom >= ZOOM_MAX}
            >
              +
            </ZoomButton>
            <button
              onClick={resetViewport}
              className="h-6 px-1.5 rounded border border-border text-[10.5px] text-text-mute hover:text-brand hover:border-brand"
            >
              复位
            </button>
          </div>
        )}
      </div>

      {view === "graph" ? (
        <div className="relative">
          {/* onPointerLeave 也要收尾：没有指针捕获，松手发生在 svg 外时收不到 pointerup */}
          <svg
            ref={svgRef}
            viewBox={`0 0 ${layout.W} ${layout.H}`}
            role="img"
            aria-label={`人物关系图，${visible.length} 位角色，${edges.length} 条关系`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onPointerLeave={endDrag}
            className="w-full rounded-lg bg-bg/50 border border-border-soft cursor-grab active:cursor-grabbing select-none"
          >
            <g
              transform={`translate(${pan.x} ${pan.y}) translate(${layout.cx} ${layout.cy}) scale(${zoom}) translate(${-layout.cx} ${-layout.cy})`}
            >
              {/* 边 */}
              {edges.map(({ rel: r, d, lx, ly, color }) => {
                const hot = hoverId === r.id;
                return (
                  <g
                    key={r.id}
                    onMouseEnter={() => setHoverId(r.id)}
                    onMouseLeave={() => setHoverId(null)}
                    className="cursor-pointer"
                  >
                    <title>{`${r.fromName} —${r.type}→ ${r.toName}${r.visible ? "" : "（暗线）"}`}</title>
                    {/* 命中区：细线本身太难指到 */}
                    <path
                      d={d}
                      stroke="transparent"
                      strokeWidth={12}
                      fill="none"
                    />
                    <path
                      d={d}
                      stroke={color}
                      strokeWidth={hot ? 2.5 : 1.5}
                      strokeDasharray={r.visible ? undefined : "5 4"}
                      opacity={hot ? 1 : 0.65}
                      fill="none"
                    />
                    {(showLabels || hot) && (
                      <>
                        <rect
                          x={lx - 17}
                          y={ly - 9}
                          width={34}
                          height={16}
                          rx={8}
                          fill="white"
                          stroke={color}
                          strokeWidth={0.75}
                        />
                        <text
                          x={lx}
                          y={ly + 3.5}
                          textAnchor="middle"
                          fontSize={9}
                          fill={color}
                        >
                          {r.type.length > 3 ? `${r.type.slice(0, 3)}…` : r.type}
                        </text>
                      </>
                    )}
                  </g>
                );
              })}
              {/* 节点 */}
              {visible.map((c) => {
                const p = layout.pos.get(c.id);
                if (!p) return null;
                const isCenter = c.id === layout.centerId;
                const rr = isCenter ? 22 : 16;
                const color = ROLE_NODE_COLOR[c.roleType] ?? ROLE_NODE_COLOR.other;
                const roleLabel = ROLE_DECOR[c.roleType].label;
                return (
                  <g
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${c.name}（${roleLabel}），打开角色详情`}
                    onClick={() => openCharacter(c.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openCharacter(c.id);
                      }
                    }}
                    className="cursor-pointer outline-none [&:focus-visible>circle]:stroke-brand"
                  >
                    <title>{`${c.name} · ${roleLabel}（点击查看详情）`}</title>
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={rr}
                      fill={color}
                      opacity={0.9}
                      strokeWidth={2}
                    />
                    <text
                      x={p.x}
                      y={p.y + 3.5}
                      textAnchor="middle"
                      fontSize={isCenter ? 12 : 10}
                      fill="white"
                      fontWeight={600}
                      pointerEvents="none"
                    >
                      {c.name.slice(0, isCenter ? 3 : 2)}
                    </text>
                    <text
                      x={p.x}
                      y={p.y + rr + 11}
                      textAnchor="middle"
                      fontSize={9}
                      fill="#8b8b99"
                      pointerEvents="none"
                    >
                      {c.name.length > 4 ? `${c.name.slice(0, 4)}…` : c.name}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>

          {/* 图区内的状态提示：没有边时"加载中"和"确实没有关系"长得一样，必须说清楚 */}
          {(relations === null || loadError) && (
            <div className="absolute inset-0 grid place-items-center rounded-lg bg-panel/70 text-[12px]">
              {loadError ? (
                <div className="text-center">
                  <p className="text-danger">{loadError}</p>
                  <button onClick={retryLoad} className="mt-1 text-brand hover:underline">
                    重试
                  </button>
                </div>
              ) : (
                <span className="text-text-mute">关系加载中…</span>
              )}
            </div>
          )}
          {relations !== null && !loadError && edges.length === 0 && (
            <div className="absolute inset-x-0 bottom-2 text-center text-[11px] text-text-mute pointer-events-none">
              {focusId
                ? "这个角色还没有任何关系"
                : "还没有关系，用下面的表单添加第一条"}
            </div>
          )}
        </div>
      ) : (
        <RelationListView
          characters={visible}
          relations={relations}
          loadError={loadError}
          onRetry={retryLoad}
          hoverId={hoverId}
          onHover={setHoverId}
          onOpen={openCharacter}
        />
      )}

      {/* 图例 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-text-mute">
        {REL_KINDS.map((k) => (
          <span key={k.label} className="flex items-center gap-1">
            <span
              className="w-3 h-0.5 rounded-full"
              style={{ background: k.color }}
            />
            {k.label}
          </span>
        ))}
        <span className="flex items-center gap-1">
          <span
            className="w-3 h-0.5 rounded-full"
            style={{ background: DEFAULT_EDGE }}
          />
          其它
        </span>
        <span className="flex items-center gap-1">
          <span className="w-3 border-t border-dashed border-text-mute" />
          暗线（未揭示）
        </span>
      </div>

      {/* 添加关系 */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <Select
          value={fromId}
          onChange={setFromId}
          options={[
            { value: "", label: "角色 A" },
            ...charOptions.filter((o) => o.value !== toId),
          ]}
          className="min-w-[92px]"
        />
        <span className="text-[11px] text-text-mute">→</span>
        <Select
          value={toId}
          onChange={setToId}
          options={[
            { value: "", label: "角色 B" },
            ...charOptions.filter((o) => o.value !== fromId),
          ]}
          className="min-w-[92px]"
        />
        <input
          value={relType}
          onChange={(e) => setRelType(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              // 中文输入法回车是上屏，不是提交
              if (isComposingEnter(e)) return;
              void addRelation();
            }
          }}
          placeholder="关系，可自填（如 师徒）"
          title="关系类型可以自己写，最多 20 字；下拉里只是常用建议"
          maxLength={TYPE_MAX}
          list="rel-suggestions"
          className="w-[160px] h-8 px-2 rounded-md border border-border bg-panel text-[12px] outline-none focus:border-brand"
        />
        <datalist id="rel-suggestions">
          {REL_SUGGESTIONS.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <label className="flex items-center gap-1 text-[11px] text-text-soft cursor-pointer select-none">
          <input
            type="checkbox"
            checked={hidden}
            onChange={(e) => setHidden(e.target.checked)}
            className="h-3.5 w-3.5 accent-brand"
          />
          暗线
        </label>
        <button
          onClick={() => void addRelation()}
          disabled={!fromId || !toId || !relType.trim() || submitting}
          className="h-8 px-3 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong disabled:opacity-50"
        >
          {submitting ? "…" : "添加"}
        </button>
      </div>

      {/* 关系列表（删除入口） */}
      {relations && relations.length > 0 && (
        <ul className="space-y-1 text-[11.5px]">
          {relations.map((r) => {
            const confirming = pendingDelete === r.id;
            const busy = deletingId === r.id;
            return (
              <li
                key={r.id}
                onMouseEnter={() => setHoverId(r.id)}
                onMouseLeave={() => setHoverId(null)}
                className="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-bg group"
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ background: relColor(r.type) }}
                />
                <span className="text-text-soft">
                  {r.fromName} <span className="text-text-mute">—{r.type}→</span>{" "}
                  {r.toName}
                  {!r.visible && (
                    <span className="ml-1 text-[10px] text-text-mute">(暗线)</span>
                  )}
                </span>
                {confirming ? (
                  <span className="ml-auto flex items-center gap-1.5">
                    <span className="text-[10.5px] text-text-mute">删除？</span>
                    <button
                      onClick={() => void removeRelation(r.id)}
                      disabled={busy}
                      className="text-[10.5px] text-danger hover:underline disabled:opacity-50"
                    >
                      {busy ? "删除中…" : "确认"}
                    </button>
                    <button
                      onClick={() => setPendingDelete(null)}
                      disabled={busy}
                      className="text-[10.5px] text-text-mute hover:text-text disabled:opacity-50"
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <button
                    onClick={() => setPendingDelete(r.id)}
                    aria-label={`删除关系：${r.fromName} ${r.type} ${r.toName}`}
                    className="ml-auto text-[10.5px] text-text-mute opacity-60 group-hover:opacity-100 focus-visible:opacity-100 hover:text-danger transition-all"
                  >
                    删除
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {formError && <div className="text-[11.5px] text-danger">{formError}</div>}
    </div>
  );
}

function ZoomButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="w-6 h-6 grid place-items-center rounded border border-border text-[12px] text-text-soft hover:text-brand hover:border-brand disabled:opacity-40"
    >
      {children}
    </button>
  );
}

/**
 * 列表视图：按角色分组列关系。节点再多也不会互相压字，
 * 是关系图在大规模下的可读性兜底。
 */
function RelationListView({
  characters,
  relations,
  loadError,
  onRetry,
  hoverId,
  onHover,
  onOpen,
}: {
  characters: CharacterSummary[];
  /** null = 还在加载；和"确实没有关系"必须区分开 */
  relations: CharacterRelationDTO[] | null;
  loadError: string | null;
  onRetry: () => void;
  hoverId: string | null;
  onHover: (id: string | null) => void;
  onOpen: (id: string) => void;
}) {
  const grouped = useMemo(() => {
    const ids = new Set(characters.map((c) => c.id));
    const map = new Map<
      string,
      Array<{ rel: CharacterRelationDTO; other: string; outgoing: boolean }>
    >();
    (relations ?? [])
      // 聚焦模式下 characters 已被裁到一跳邻居，关系也跟着裁，两边口径才一致
      .filter((r) => ids.has(r.fromId) && ids.has(r.toId))
      .forEach((r) => {
        const push = (owner: string, other: string, outgoing: boolean) => {
          const list = map.get(owner) ?? [];
          list.push({ rel: r, other, outgoing });
          map.set(owner, list);
        };
        push(r.fromId, r.toName, true);
        push(r.toId, r.fromName, false);
      });
    return characters
      .map((c) => ({ c, rels: map.get(c.id) ?? [] }))
      .sort((a, b) => b.rels.length - a.rels.length);
  }, [characters, relations]);

  const withRels = grouped.filter((g) => g.rels.length > 0);
  const without = grouped.length - withRels.length;

  if (loadError) {
    return (
      <div className="rounded-lg border border-danger/30 bg-danger/5 py-8 text-center text-[12px] text-danger">
        {loadError}
        <button onClick={onRetry} className="ml-1 text-brand hover:underline">
          重试
        </button>
      </div>
    );
  }
  if (relations === null) {
    return (
      <div className="rounded-lg border border-border-soft bg-bg/40 py-8 text-center text-[12px] text-text-mute">
        关系加载中…
      </div>
    );
  }
  if (withRels.length === 0) {
    return (
      <div className="rounded-lg border border-border-soft bg-bg/40 py-8 text-center text-[12px] text-text-mute">
        还没有关系，用下面的表单添加第一条。
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border-soft bg-bg/40 p-2 space-y-1.5">
      {withRels.map(({ c, rels }) => (
        <div key={c.id} className="text-[12px]">
          <button
            onClick={() => onOpen(c.id)}
            className="font-medium text-text hover:text-brand hover:underline"
          >
            {c.name}
          </button>
          <span className="ml-1 text-[10.5px] text-text-mute">
            {rels.length} 条
          </span>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {rels.map(({ rel, other, outgoing }) => (
              <span
                key={`${rel.id}-${outgoing ? "out" : "in"}`}
                onMouseEnter={() => onHover(rel.id)}
                onMouseLeave={() => onHover(null)}
                className={`px-1.5 py-0.5 rounded text-[11px] border transition-colors ${
                  hoverId === rel.id
                    ? "border-brand bg-brand-soft text-brand"
                    : "border-border-soft bg-panel text-text-soft"
                }`}
                style={{
                  borderLeftWidth: 3,
                  borderLeftColor: relColor(rel.type),
                }}
              >
                {outgoing ? `—${rel.type}→ ` : `←${rel.type}— `}
                {other}
                {!rel.visible && (
                  <span className="ml-0.5 text-[10px] text-text-mute">暗</span>
                )}
              </span>
            ))}
          </div>
        </div>
      ))}
      {without > 0 && (
        <p className="pt-1 text-[10.5px] text-text-mute border-t border-border-soft">
          另有 {without} 位角色暂无任何关系
        </p>
      )}
    </div>
  );
}
