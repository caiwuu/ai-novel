"use client";

/**
 * 人物关系图（/compose 中栏 + 全屏编辑）。
 *
 * 旧版是「主角居中 + 其余均布一圈」的静态 SVG：三个人时就是一条竖线，
 * 节点拖不动、关系只能删了重建、标签截成三个字，卡片里也放不大。这一版按「能编辑的画布」重写：
 *
 * - 布局：≤ 8 人均布在圆上（三人是三角形，不会排成直线），更多人用力导向；
 *   作者拖过的位置存进 Character.graphX/Y，下次打开原样还原，「自动排列」清空回自动布局
 * - 交互：拖人物 = 挪位置；拖空白 = 平移；滚轮（卡片里要按住 ⌘/Ctrl）/ 触控板捏合 = 缩放；
 *   选中人物后拖它右下角的 ＋ 到另一个人物 = 新建关系；点连线或标签 = 改类型 / 明暗 / 方向 / 删除
 * - 卡片里空间有限，「放大编辑」打开全屏画布，两边共用同一份数据
 * - 人多时可切列表视图，或只看某个角色的直接关系
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  apiRelations,
  type CharacterRelationDTO,
  type CharacterSummary,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { ROLE_DECOR } from "@/lib/format";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { isComposingEnter } from "@/lib/ime";

// ---------------------------------------------------------------------------
// 关系类型 → 颜色
// ---------------------------------------------------------------------------

/**
 * 关系类型是自由文本（1-20 字），这里只是按关键词归到几种颜色，
 * 作者自己填的「杀师之仇」「救命之恩」也能落到合适的颜色里。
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
/** 超过这么多角色时默认落到列表视图 */
const LIST_DEFAULT_THRESHOLD = 30;
/** 边多到这个数以上时默认收起标签，只在 hover / 选中时显示 */
const LABEL_AUTO_HIDE_EDGES = 24;

const K_MIN = 0.3;
const K_MAX = 3;

type ViewMode = "graph" | "list";
type Pt = { x: number; y: number };
type CreateInput = { fromId: string; toId: string; type: string; visible: boolean };
type UpdateInput = { type?: string; visible?: boolean; reverse?: boolean };

interface Props {
  workId: string;
  characters: CharacterSummary[];
}

// ---------------------------------------------------------------------------
// 布局
// ---------------------------------------------------------------------------

/**
 * 没有手动位置的角色放哪里。
 * - 全都没摆过且人数 ≤ 8：均布在圆上，按关系把相连的人排在相邻位置，减少交叉
 * - 否则：力导向（斥力 + 关系弹簧 + 弱向心），已摆过的人固定不动
 * 结果是确定性的（初始位置按序号），同样的数据每次打开长得一样。
 */
function computeLayout(
  chars: CharacterSummary[],
  rels: CharacterRelationDTO[],
  saved: Map<string, Pt>,
): Map<string, Pt> {
  const out = new Map<string, Pt>();
  const free = chars.filter((c) => !saved.has(c.id));
  chars.forEach((c) => {
    const p = saved.get(c.id);
    if (p) out.set(c.id, p);
  });
  if (free.length === 0) return out;

  const n = chars.length;
  const R = Math.max(150, (n * 120) / (2 * Math.PI));

  if (saved.size === 0 && n <= 8) {
    const adj = new Map<string, Set<string>>();
    rels.forEach((r) => {
      if (!adj.has(r.fromId)) adj.set(r.fromId, new Set());
      if (!adj.has(r.toId)) adj.set(r.toId, new Set());
      adj.get(r.fromId)!.add(r.toId);
      adj.get(r.toId)!.add(r.fromId);
    });
    const rest = [...chars];
    const first =
      rest.find((c) => c.roleType === "hero") ??
      rest.find((c) => c.roleType === "heroine") ??
      rest[0];
    const order: CharacterSummary[] = [first];
    rest.splice(rest.indexOf(first), 1);
    while (rest.length) {
      const last = order[order.length - 1];
      const next = rest.find((c) => adj.get(last.id)?.has(c.id)) ?? rest[0];
      order.push(next);
      rest.splice(rest.indexOf(next), 1);
    }
    order.forEach((c, i) => {
      const a = (2 * Math.PI * i) / n - Math.PI / 2;
      out.set(c.id, { x: R * Math.cos(a), y: R * Math.sin(a) });
    });
    return out;
  }

  // 力导向
  const pos = new Map<string, Pt>();
  chars.forEach((c, i) => {
    const s = saved.get(c.id);
    if (s) pos.set(c.id, { ...s });
    else {
      const a = (2 * Math.PI * i) / n - Math.PI / 2;
      pos.set(c.id, { x: R * Math.cos(a), y: R * Math.sin(a) });
    }
  });
  const ids = chars.map((c) => c.id);
  const L = 170;
  const ITER = 300;
  for (let it = 0; it < ITER; it++) {
    const disp = new Map<string, Pt>(ids.map((id) => [id, { x: 0, y: 0 }]));
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = pos.get(ids[i])!;
        const b = pos.get(ids[j])!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = (i - j) * 0.5;
          dy = 0.5;
          d2 = 1;
        }
        const d = Math.sqrt(d2);
        const f = (L * L) / d2;
        disp.get(ids[i])!.x += (dx / d) * f;
        disp.get(ids[i])!.y += (dy / d) * f;
        disp.get(ids[j])!.x -= (dx / d) * f;
        disp.get(ids[j])!.y -= (dy / d) * f;
      }
    }
    rels.forEach((r) => {
      const a = pos.get(r.fromId);
      const b = pos.get(r.toId);
      if (!a || !b) return;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const d = Math.hypot(dx, dy) || 1;
      const f = (d - L) * 0.1;
      disp.get(r.fromId)!.x -= (dx / d) * f;
      disp.get(r.fromId)!.y -= (dy / d) * f;
      disp.get(r.toId)!.x += (dx / d) * f;
      disp.get(r.toId)!.y += (dy / d) * f;
    });
    const temp = 30 * (1 - it / ITER) + 1;
    ids.forEach((id) => {
      if (saved.has(id)) return;
      const p = pos.get(id)!;
      const v = disp.get(id)!;
      v.x -= p.x * 0.01;
      v.y -= p.y * 0.01;
      const m = Math.hypot(v.x, v.y) || 1;
      p.x += (v.x / m) * Math.min(m, temp);
      p.y += (v.y / m) * Math.min(m, temp);
    });
  }
  free.forEach((c) => out.set(c.id, pos.get(c.id)!));
  return out;
}

function nodeRadius(c: CharacterSummary | undefined): number {
  return c && (c.roleType === "hero" || c.roleType === "heroine") ? 30 : 24;
}

/** 标签宽度：中文按 12px 一个字估，够用且不用测量 DOM */
function labelWidth(text: string): number {
  return Math.min(10, text.length) * 12 + 18;
}

// ---------------------------------------------------------------------------
// 主组件
// ---------------------------------------------------------------------------

export function RelationGraph({ workId, characters }: Props) {
  const router = useRouter();
  const [relations, setRelations] = useState<CharacterRelationDTO[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [expanded, setExpanded] = useState(false);

  // 作者摆过的位置（服务端 graphX/Y）；拖动后本地先更新再存
  const [saved, setSaved] = useState<Map<string, Pt>>(() => {
    const m = new Map<string, Pt>();
    characters.forEach((c) => {
      if (c.graphX != null && c.graphY != null) m.set(c.id, { x: c.graphX, y: c.graphY });
    });
    return m;
  });

  const [pickedView, setPickedView] = useState<ViewMode | null>(null);
  const [focusId, setFocusId] = useState("");
  const [labelPref, setLabelPref] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    apiRelations
      .list(workId)
      .then((rs) => {
        if (alive) setRelations(rs);
      })
      .catch((e) => {
        if (alive) setLoadError(formatApiError(e, { fallback: "人物关系加载失败" }));
      });
    return () => {
      alive = false;
    };
  }, [workId, reloadTick]);

  // 全屏时 Esc 退出、锁住背后页面的滚动
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as HTMLElement)?.closest?.("input,textarea")) {
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const retryLoad = () => {
    setLoadError(null);
    setRelations(null);
    setReloadTick((t) => t + 1);
  };

  const createRelation = useCallback(
    async (input: CreateInput) => {
      setActionError(null);
      try {
        const created = await apiRelations.create(workId, input);
        setRelations((rs) => [...(rs ?? []), created]);
        return true;
      } catch (e) {
        setActionError(formatApiError(e, { fallback: "添加关系失败" }));
        return false;
      }
    },
    [workId],
  );

  const updateRelation = useCallback(async (id: string, patch: UpdateInput) => {
    setActionError(null);
    try {
      const updated = await apiRelations.update(id, patch);
      setRelations((rs) => rs?.map((r) => (r.id === id ? updated : r)) ?? rs);
      return true;
    } catch (e) {
      setActionError(formatApiError(e, { fallback: "修改关系失败" }));
      return false;
    }
  }, []);

  const removeRelation = useCallback(async (id: string) => {
    setActionError(null);
    try {
      await apiRelations.remove(id);
      setRelations((rs) => rs?.filter((r) => r.id !== id) ?? rs);
      return true;
    } catch (e) {
      setActionError(formatApiError(e, { fallback: "删除关系失败" }));
      return false;
    }
  }, []);

  const savePositions = useCallback(
    async (positions: Map<string, Pt>) => {
      setSaved((prev) => {
        const m = new Map(prev);
        positions.forEach((p, id) => m.set(id, p));
        return m;
      });
      try {
        await apiRelations.saveLayout(workId, {
          positions: [...positions].map(([id, p]) => ({
            id,
            x: Math.round(p.x * 10) / 10,
            y: Math.round(p.y * 10) / 10,
          })),
        });
      } catch (e) {
        setActionError(formatApiError(e, { fallback: "位置保存失败，刷新后会回到之前的位置" }));
      }
    },
    [workId],
  );

  const resetLayout = useCallback(async () => {
    setSaved(new Map());
    try {
      await apiRelations.saveLayout(workId, { reset: true });
    } catch (e) {
      setActionError(formatApiError(e, { fallback: "重置位置失败" }));
    }
  }, [workId]);

  const openCharacter = useCallback(
    (id: string) => router.push(`/characters?work=${workId}&active=${id}`),
    [router, workId],
  );

  const view: ViewMode =
    pickedView ?? (characters.length > LIST_DEFAULT_THRESHOLD ? "list" : "graph");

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

  if (characters.length === 0) {
    return (
      <p className="text-[12px] text-text-mute py-6 text-center">
        还没有角色。先在「构思 → 人物」创建角色，再回来编织关系网。
      </p>
    );
  }

  const charOptions = characters.map((c) => ({ value: c.id, label: c.name }));
  const edgeCount = relations?.length ?? 0;
  const showLabels = labelPref ?? edgeCount <= LABEL_AUTO_HIDE_EDGES;

  const toolbar = (inModal: boolean) => (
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
        onChange={setFocusId}
        options={[{ value: "", label: "全部角色" }, ...charOptions]}
        className="min-w-[104px]"
      />
      {focusId && <span className="text-[10.5px] text-text-mute">只看 TA 的直接关系</span>}
      <div className="ml-auto flex items-center gap-1.5">
        {view === "graph" && (
          <label className="flex items-center gap-1.5 text-[11px] text-text-mute cursor-pointer select-none whitespace-nowrap">
            <Checkbox
              checked={showLabels}
              onChange={setLabelPref}
              size="sm"
            />
            标签
          </label>
        )}
        {inModal ? (
          <button
            onClick={() => setExpanded(false)}
            className="h-7 px-3 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong"
          >
            完成
          </button>
        ) : (
          <button
            onClick={() => setExpanded(true)}
            className="h-7 px-2.5 rounded-md border border-brand/40 text-brand text-[11.5px] hover:bg-brand-soft"
          >
            放大编辑
          </button>
        )}
      </div>
    </div>
  );

  const body = (inModal: boolean) =>
    view === "graph" ? (
      <GraphCanvas
        characters={visible}
        relations={relations}
        loadError={loadError}
        onRetry={retryLoad}
        saved={saved}
        showLabels={showLabels}
        big={inModal}
        onSavePositions={savePositions}
        onResetLayout={resetLayout}
        onCreate={createRelation}
        onUpdate={updateRelation}
        onRemove={removeRelation}
        onOpenCharacter={openCharacter}
      />
    ) : (
      <RelationListView
        characters={visible}
        relations={relations}
        loadError={loadError}
        onRetry={retryLoad}
        onOpen={openCharacter}
        onRemove={removeRelation}
      />
    );

  return (
    <div className="flex flex-col gap-3">
      {toolbar(false)}
      {expanded ? (
        <div className="rounded-lg border border-dashed border-border bg-bg/40 py-10 text-center text-[12px] text-text-mute">
          正在全屏编辑人物关系…
        </div>
      ) : (
        body(false)
      )}
      <Legend />
      <AddRelationForm characters={characters} onCreate={createRelation} />
      {actionError && <div className="text-[11.5px] text-danger">{actionError}</div>}

      {expanded && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-stretch justify-center p-6">
          <div className="bg-panel rounded-xl shadow-2xl flex-1 max-w-[1400px] flex flex-col p-4 gap-3 min-h-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold">人物关系图</h2>
              <span className="text-[12px] text-text-mute">
                {characters.length} 位角色 · {edgeCount} 条关系 · Esc 退出
              </span>
            </div>
            {toolbar(true)}
            <div className="flex-1 min-h-0 flex flex-col">{body(true)}</div>
            <Legend />
            <AddRelationForm characters={characters} onCreate={createRelation} />
            {actionError && <div className="text-[11.5px] text-danger">{actionError}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 画布
// ---------------------------------------------------------------------------

interface CanvasProps {
  characters: CharacterSummary[];
  relations: CharacterRelationDTO[] | null;
  loadError: string | null;
  onRetry: () => void;
  saved: Map<string, Pt>;
  showLabels: boolean;
  big: boolean;
  onSavePositions: (p: Map<string, Pt>) => void;
  onResetLayout: () => void;
  onCreate: (i: CreateInput) => Promise<boolean>;
  onUpdate: (id: string, p: UpdateInput) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
  onOpenCharacter: (id: string) => void;
}

type Drag =
  | { kind: "pan"; sx: number; sy: number; tx: number; ty: number; moved: boolean }
  | { kind: "node"; id: string; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  | { kind: "link"; fromId: string; cur: Pt };

function GraphCanvas({
  characters,
  relations,
  loadError,
  onRetry,
  saved,
  showLabels,
  big,
  onSavePositions,
  onResetLayout,
  onCreate,
  onUpdate,
  onRemove,
  onOpenCharacter,
}: CanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  // 0 = 还没量到真实尺寸；首次「适应画布」必须等量到之后再做，否则按占位尺寸算会把人挤出画布
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ k: 1, tx: 300, ty: 200 });
  const dragRef = useRef<Drag | null>(null);
  const [dragKind, setDragKind] = useState<Drag["kind"] | null>(null);
  const [linkCur, setLinkCur] = useState<{ fromId: string; cur: Pt } | null>(null);
  // 拖动中的临时位置（松手才落到 saved）
  const [live, setLive] = useState<Map<string, Pt> | null>(null);
  const [selNode, setSelNode] = useState<string | null>(null);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const [newRel, setNewRel] = useState<{ fromId: string; toId: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const fittedRef = useRef(false);

  const rels = useMemo(() => relations ?? [], [relations]);
  const byId = useMemo(() => new Map(characters.map((c) => [c.id, c])), [characters]);

  const layout = useMemo(
    () => computeLayout(characters, rels, saved),
    [characters, rels, saved],
  );
  const pos = live ?? layout;

  // viewBox 跟随容器尺寸：画布 1 单位 = 1 屏幕像素，缩放平移才好算
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) setSize({ w, h });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    const pts = [...layout.values()];
    if (pts.length === 0) return;
    const pad = 80;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs) - pad;
    const maxX = Math.max(...xs) + pad;
    const minY = Math.min(...ys) - pad;
    const maxY = Math.max(...ys) + pad;
    const k = Math.max(K_MIN, Math.min(1.3, size.w / (maxX - minX), size.h / (maxY - minY)));
    setView({
      k,
      tx: size.w / 2 - ((minX + maxX) / 2) * k,
      ty: size.h / 2 - ((minY + maxY) / 2) * k,
    });
  }, [layout, size]);

  // 拿到真实尺寸后适应一次；之后作者在摆位置，不要自己乱跳
  useEffect(() => {
    if (fittedRef.current || size.w < 50 || layout.size === 0) return;
    fittedRef.current = true;
    fit();
  }, [fit, size, layout]);

  /** 屏幕坐标 → svg 视口坐标（窄屏 body 有 zoom，按实际渲染尺寸折算） */
  const toViewport = useCallback(
    (clientX: number, clientY: number): Pt => {
      const r = svgRef.current!.getBoundingClientRect();
      return {
        x: ((clientX - r.left) * size.w) / (r.width || 1),
        y: ((clientY - r.top) * size.h) / (r.height || 1),
      };
    },
    [size],
  );
  const toWorld = useCallback(
    (clientX: number, clientY: number): Pt => {
      const v = toViewport(clientX, clientY);
      return { x: (v.x - view.tx) / view.k, y: (v.y - view.ty) / view.k };
    },
    [toViewport, view],
  );

  const zoomAt = useCallback((factor: number, cx: number, cy: number) => {
    setView((v) => {
      const k = Math.max(K_MIN, Math.min(K_MAX, v.k * factor));
      const f = k / v.k;
      return { k, tx: cx - (cx - v.tx) * f, ty: cy - (cy - v.ty) * f };
    });
  }, []);

  // 滚轮：全屏里直接缩放；卡片里留给页面滚动，按住 ⌘/Ctrl（含触控板捏合）才缩放
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!big && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const p = toViewport(e.clientX, e.clientY);
      zoomAt(Math.exp(-e.deltaY * 0.0015), p.x, p.y);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [big, toViewport, zoomAt]);

  const nodeAt = useCallback(
    (p: Pt, except?: string): string | null => {
      for (const c of characters) {
        if (c.id === except) continue;
        const q = pos.get(c.id);
        if (q && Math.hypot(q.x - p.x, q.y - p.y) <= nodeRadius(c) + 8) return c.id;
      }
      return null;
    },
    [characters, pos],
  );

  const clearSelection = () => {
    setSelNode(null);
    setSelEdge(null);
    setNewRel(null);
  };

  // ---- 指针 ----
  const begin = (e: React.PointerEvent, d: Drag) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    svgRef.current?.setPointerCapture?.(e.pointerId);
    dragRef.current = d;
    setDragKind(d.kind);
    if (d.kind === "link") setLinkCur({ fromId: d.fromId, cur: d.cur });
  };
  const onBgDown = (e: React.PointerEvent) =>
    begin(e, { kind: "pan", sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty, moved: false });
  const onNodeDown = (e: React.PointerEvent, id: string) => {
    const p = pos.get(id);
    if (!p) return;
    begin(e, { kind: "node", id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, moved: false });
  };
  const onHandleDown = (e: React.PointerEvent, id: string) =>
    begin(e, { kind: "link", fromId: id, cur: toWorld(e.clientX, e.clientY) });

  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const r = svgRef.current!.getBoundingClientRect();
    const scale = size.w / (r.width || 1);
    if (d.kind === "pan") {
      const dx = (e.clientX - d.sx) * scale;
      const dy = (e.clientY - d.sy) * scale;
      if (!d.moved && Math.hypot(dx, dy) > 3) d.moved = true;
      if (d.moved) setView((v) => ({ ...v, tx: d.tx + dx, ty: d.ty + dy }));
    } else if (d.kind === "node") {
      const dx = ((e.clientX - d.sx) * scale) / view.k;
      const dy = ((e.clientY - d.sy) * scale) / view.k;
      if (!d.moved && Math.hypot(dx, dy) > 3) d.moved = true;
      if (d.moved) {
        setLive((prev) => {
          const m = new Map(prev ?? layout);
          m.set(d.id, { x: d.ox + dx, y: d.oy + dy });
          return m;
        });
      }
    } else {
      const cur = toWorld(e.clientX, e.clientY);
      d.cur = cur;
      setLinkCur({ fromId: d.fromId, cur });
    }
  };

  const onUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragKind(null);
    if (!d) return;
    if (d.kind === "pan") {
      if (!d.moved) clearSelection();
    } else if (d.kind === "node") {
      if (d.moved && live) {
        // 摆过一个人就把整张图当前的位置都存下：否则下次打开其余人重新自动布局，会挪位
        onSavePositions(live);
        setLive(null);
      } else {
        setSelNode((s) => (s === d.id ? null : d.id));
        setSelEdge(null);
        setNewRel(null);
      }
    } else {
      setLinkCur(null);
      const target = nodeAt(d.cur, d.fromId);
      if (target) {
        setNewRel({ fromId: d.fromId, toId: target });
        setSelEdge(null);
      }
    }
  };

  // ---- 边几何 ----
  const edges = useMemo(() => {
    const rows = rels.filter((r) => pos.has(r.fromId) && pos.has(r.toId));
    const keyOf = (r: CharacterRelationDTO) => [r.fromId, r.toId].slice().sort().join("|");
    const total = new Map<string, number>();
    rows.forEach((r) => total.set(keyOf(r), (total.get(keyOf(r)) ?? 0) + 1));
    const used = new Map<string, number>();
    return rows.map((r) => {
      const k = keyOf(r);
      const slot = used.get(k) ?? 0;
      used.set(k, slot + 1);
      // 同一对人物的多条关系（含反向）按序号弯开；按「排序后方向」统一法线，反向那条才不会弯回同一侧
      const lo = [r.fromId, r.toId].slice().sort()[0];
      const sign = r.fromId === lo ? 1 : -1;
      const n = total.get(k) ?? 1;
      const offset = (slot - (n - 1) / 2) * 50 * sign;
      const a = pos.get(r.fromId)!;
      const b = pos.get(r.toId)!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ctrl = {
        x: (a.x + b.x) / 2 + (-dy / len) * offset,
        y: (a.y + b.y) / 2 + (dx / len) * offset,
      };
      // 两端退到圆边上，箭头才看得见
      const ra = nodeRadius(byId.get(r.fromId));
      const rb = nodeRadius(byId.get(r.toId)) + 4;
      const ua = { x: ctrl.x - a.x, y: ctrl.y - a.y };
      const ub = { x: ctrl.x - b.x, y: ctrl.y - b.y };
      const la = Math.hypot(ua.x, ua.y) || 1;
      const lb = Math.hypot(ub.x, ub.y) || 1;
      const s = { x: a.x + (ua.x / la) * ra, y: a.y + (ua.y / la) * ra };
      const t = { x: b.x + (ub.x / lb) * rb, y: b.y + (ub.y / lb) * rb };
      return {
        rel: r,
        d: `M${s.x},${s.y} Q${ctrl.x},${ctrl.y} ${t.x},${t.y}`,
        lx: (s.x + 2 * ctrl.x + t.x) / 4,
        ly: (s.y + 2 * ctrl.y + t.y) / 4,
        color: relColor(r.type),
      };
    });
  }, [rels, pos, byId]);

  const toScreen = (p: Pt) => ({ x: p.x * view.k + view.tx, y: p.y * view.k + view.ty });
  const selEdgeGeo = edges.find((e) => e.rel.id === selEdge);
  const selNodeChar = selNode ? byId.get(selNode) : undefined;
  const isNeighbor = (id: string) =>
    rels.some(
      (x) => (x.fromId === selNode && x.toId === id) || (x.toId === selNode && x.fromId === id),
    );
  const linkTarget = linkCur ? nodeAt(linkCur.cur, linkCur.fromId) : null;

  return (
    <div
      ref={wrapRef}
      className="relative rounded-lg bg-bg/50 border border-border-soft overflow-hidden select-none outline-none"
      style={big ? { flex: 1, minHeight: 0 } : { height: 460 }}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape" && (selNode || selEdge || newRel)) {
          e.stopPropagation();
          clearSelection();
        }
      }}
    >
      <svg
        ref={svgRef}
        width="100%"
        height="100%"
        viewBox={`0 0 ${size.w || 1} ${size.h || 1}`}
        className={`absolute inset-0 touch-none ${dragKind === "pan" ? "cursor-grabbing" : "cursor-grab"}`}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        role="img"
        aria-label={`人物关系图，${characters.length} 位角色，${edges.length} 条关系`}
      >
        <defs>
          {[...new Set([...REL_KINDS.map((k) => k.color), DEFAULT_EDGE])].map((c) => (
            <marker
              key={c}
              id={`rg-arrow-${c.slice(1)}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0,0 L10,5 L0,10 z" fill={c} />
            </marker>
          ))}
        </defs>
        <rect width={size.w} height={size.h} fill="transparent" onPointerDown={onBgDown} />
        <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
          {edges.map(({ rel: r, d, lx, ly, color }) => {
            const hot = hoverEdge === r.id || selEdge === r.id;
            const dim = !!selNode && r.fromId !== selNode && r.toId !== selNode;
            const label = r.type.length > 10 ? `${r.type.slice(0, 10)}…` : r.type;
            const w = labelWidth(label);
            return (
              <g
                key={r.id}
                opacity={dim ? 0.15 : 1}
                className="cursor-pointer"
                onPointerEnter={() => setHoverEdge(r.id)}
                onPointerLeave={() => setHoverEdge(null)}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelEdge(r.id);
                  setSelNode(null);
                  setNewRel(null);
                }}
              >
                <title>{`${r.fromName} → ${r.toName}：${r.type}${r.visible ? "" : "（暗线）"}——点击修改`}</title>
                <path d={d} stroke="transparent" strokeWidth={16} fill="none" />
                <path
                  d={d}
                  stroke={color}
                  strokeWidth={hot ? 3 : 2}
                  strokeDasharray={r.visible ? undefined : "6 5"}
                  fill="none"
                  markerEnd={`url(#rg-arrow-${color.slice(1)})`}
                />
                {(showLabels || hot) && (
                  <g>
                    <rect
                      x={lx - w / 2}
                      y={ly - 11}
                      width={w}
                      height={22}
                      rx={11}
                      fill="white"
                      stroke={color}
                      strokeWidth={hot ? 1.5 : 1}
                    />
                    <text x={lx} y={ly + 4} textAnchor="middle" fontSize={12} fill={color}>
                      {label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {linkCur && pos.get(linkCur.fromId) && (
            <line
              x1={pos.get(linkCur.fromId)!.x}
              y1={pos.get(linkCur.fromId)!.y}
              x2={linkCur.cur.x}
              y2={linkCur.cur.y}
              stroke="#6c5ce7"
              strokeWidth={2}
              strokeDasharray="5 4"
              pointerEvents="none"
            />
          )}

          {characters.map((c) => {
            const p = pos.get(c.id);
            if (!p) return null;
            const r = nodeRadius(c);
            const color = ROLE_NODE_COLOR[c.roleType] ?? ROLE_NODE_COLOR.other;
            const sel = selNode === c.id;
            const dim = !!selNode && !sel && !isNeighbor(c.id);
            return (
              <g key={c.id} opacity={dim ? 0.35 : 1}>
                <g
                  onPointerDown={(e) => onNodeDown(e, c.id)}
                  onDoubleClick={() => onOpenCharacter(c.id)}
                  className="cursor-move"
                >
                  <title>{`${c.name} · ${ROLE_DECOR[c.roleType].label}（拖动挪位置 · 单击选中 · 双击打开角色卡）`}</title>
                  {(sel || linkTarget === c.id) && (
                    <circle cx={p.x} cy={p.y} r={r + 6} fill="none" stroke="#6c5ce7" strokeWidth={2} />
                  )}
                  <circle cx={p.x} cy={p.y} r={r} fill={color} />
                  <text
                    x={p.x}
                    y={p.y + 4.5}
                    textAnchor="middle"
                    fontSize={
                      c.name.length >= 3
                        ? r >= 30
                          ? 12.5
                          : 11
                        : r >= 30
                          ? 15
                          : 13
                    }
                    fontWeight={600}
                    fill="white"
                    pointerEvents="none"
                  >
                    {c.name.length <= 3 ? c.name : c.name.slice(0, 2)}
                  </text>
                  <text
                    x={p.x}
                    y={p.y + r + 17}
                    textAnchor="middle"
                    fontSize={12.5}
                    fill="#4b4b58"
                    pointerEvents="none"
                  >
                    {c.name}
                  </text>
                </g>
                {sel && (
                  <g onPointerDown={(e) => onHandleDown(e, c.id)} className="cursor-crosshair">
                    <title>拖到另一个人物上，建立关系</title>
                    <circle
                      cx={p.x + r * 0.85}
                      cy={p.y - r * 0.85}
                      r={11}
                      fill="#6c5ce7"
                      stroke="white"
                      strokeWidth={2}
                    />
                    <text
                      x={p.x + r * 0.85}
                      y={p.y - r * 0.85 + 5}
                      textAnchor="middle"
                      fontSize={15}
                      fill="white"
                      pointerEvents="none"
                    >
                      +
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {/* 右上：视图控制 */}
      <div className="absolute top-2 right-2 flex items-center gap-0.5 bg-panel/95 rounded-md border border-border-soft p-0.5 shadow-sm">
        <CtlButton label="缩小" onClick={() => zoomAt(1 / 1.25, size.w / 2, size.h / 2)}>
          −
        </CtlButton>
        <span className="text-[10.5px] text-text-mute w-9 text-center tabular-nums">
          {Math.round(view.k * 100)}%
        </span>
        <CtlButton label="放大" onClick={() => zoomAt(1.25, size.w / 2, size.h / 2)}>
          +
        </CtlButton>
        <CtlButton label="适应画布" onClick={fit} wide>
          适应
        </CtlButton>
        {confirmReset ? (
          <span className="flex items-center gap-1 px-1 text-[10.5px]">
            <span className="text-text-mute">清除手动位置？</span>
            <button
              className="text-danger hover:underline"
              onClick={() => {
                setConfirmReset(false);
                onResetLayout();
                fittedRef.current = false;
              }}
            >
              确认
            </button>
            <button className="text-text-mute hover:text-text" onClick={() => setConfirmReset(false)}>
              取消
            </button>
          </span>
        ) : (
          <CtlButton label="自动排列（清除手动摆放的位置）" onClick={() => setConfirmReset(true)} wide>
            自动排列
          </CtlButton>
        )}
      </div>

      {/* 左下：操作提示 */}
      <div className="absolute left-2 bottom-2 max-w-[calc(100%-1rem)] text-[10.5px] text-text-mute bg-panel/85 rounded px-1.5 py-0.5 pointer-events-none">
        {selNode
          ? "把紫色 ＋ 拖到另一个人物上建立关系 · 双击打开角色卡"
          : `拖人物挪位置 · 点人物后拖 ＋ 连线 · 点连线修改 · ${big ? "滚轮缩放" : "⌘/Ctrl + 滚轮缩放"}`}
      </div>

      {(relations === null || loadError) && (
        <div className="absolute inset-0 grid place-items-center bg-panel/70 text-[12px]">
          {loadError ? (
            <div className="text-center">
              <p className="text-danger">{loadError}</p>
              <button onClick={onRetry} className="mt-1 text-brand hover:underline">
                重试
              </button>
            </div>
          ) : (
            <span className="text-text-mute">关系加载中…</span>
          )}
        </div>
      )}
      {relations !== null && !loadError && edges.length === 0 && !selNode && !newRel && (
        <div className="absolute inset-x-0 top-12 text-center text-[11.5px] text-text-mute pointer-events-none">
          还没有关系：点一个人物，把出现的 ＋ 拖到另一个人物上
        </div>
      )}

      {selNodeChar && !newRel && pos.get(selNodeChar.id) && (
        <Popover
          at={toScreen(pos.get(selNodeChar.id)!)}
          offsetY={nodeRadius(selNodeChar) * view.k + 28}
          size={size}
          width={200}
        >
          <div className="text-[12.5px] font-medium">{selNodeChar.name}</div>
          <div className="text-[11px] text-text-mute">
            {ROLE_DECOR[selNodeChar.roleType].label} · {rels.filter((x) => x.fromId === selNodeChar.id || x.toId === selNodeChar.id).length} 条关系
          </div>
          <button
            onClick={() => onOpenCharacter(selNodeChar.id)}
            className="mt-1.5 text-[11.5px] text-brand hover:underline"
          >
            打开角色卡 →
          </button>
        </Popover>
      )}

      {newRel && pos.get(newRel.fromId) && pos.get(newRel.toId) && (
        <Popover
          at={toScreen({
            x: (pos.get(newRel.fromId)!.x + pos.get(newRel.toId)!.x) / 2,
            y: (pos.get(newRel.fromId)!.y + pos.get(newRel.toId)!.y) / 2,
          })}
          offsetY={16}
          size={size}
        >
          <RelationEditor
            title={`${byId.get(newRel.fromId)?.name} → ${byId.get(newRel.toId)?.name}`}
            initialType=""
            initialVisible
            submitLabel="添加"
            onSubmit={async (type, visible) => {
              const ok = await onCreate({ ...newRel, type, visible });
              if (ok) {
                setNewRel(null);
                setSelNode(null);
              }
              return ok;
            }}
            onCancel={() => setNewRel(null)}
          />
        </Popover>
      )}

      {selEdgeGeo && (
        <Popover at={toScreen({ x: selEdgeGeo.lx, y: selEdgeGeo.ly })} offsetY={20} size={size}>
          <RelationEditor
            key={`${selEdgeGeo.rel.id}-${selEdgeGeo.rel.fromId}`}
            title={`${selEdgeGeo.rel.fromName} → ${selEdgeGeo.rel.toName}`}
            initialType={selEdgeGeo.rel.type}
            initialVisible={selEdgeGeo.rel.visible}
            submitLabel="保存"
            onSubmit={async (type, visible) => {
              const ok = await onUpdate(selEdgeGeo.rel.id, { type, visible });
              if (ok) setSelEdge(null);
              return ok;
            }}
            onReverse={() => onUpdate(selEdgeGeo.rel.id, { reverse: true })}
            onDelete={async () => {
              const ok = await onRemove(selEdgeGeo.rel.id);
              if (ok) setSelEdge(null);
            }}
            onCancel={() => setSelEdge(null)}
          />
        </Popover>
      )}
    </div>
  );
}

function CtlButton({
  label,
  onClick,
  children,
  wide,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`${wide ? "px-1.5" : "w-6"} h-6 grid place-items-center rounded text-[11.5px] text-text-soft hover:bg-bg hover:text-brand`}
    >
      {children}
    </button>
  );
}

/** 画布内浮层：贴在锚点下方，放不下就翻到上方，左右收进画布 */
function Popover({
  at,
  offsetY,
  size,
  width = 280,
  children,
}: {
  at: Pt;
  offsetY: number;
  size: { w: number; h: number };
  width?: number;
  children: React.ReactNode;
}) {
  const W = Math.min(width, size.w - 16);
  const left = Math.max(8, Math.min(size.w - W - 8, at.x - W / 2));
  const EST_H = 210;
  const below = at.y + offsetY;
  const flip = below + EST_H > size.h && at.y - offsetY - EST_H > 0;
  const style: React.CSSProperties = flip
    ? { left, bottom: size.h - (at.y - offsetY), width: W }
    : { left, top: Math.max(8, Math.min(below, size.h - EST_H - 8)), width: W };
  return (
    <div
      className="absolute z-10 bg-panel border border-border rounded-lg shadow-lg p-3"
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

/** 新建 / 编辑关系共用：类型（自由填 + 常用建议）、明暗、方向、删除 */
function RelationEditor({
  title,
  initialType,
  initialVisible,
  submitLabel,
  onSubmit,
  onReverse,
  onDelete,
  onCancel,
}: {
  title: string;
  initialType: string;
  initialVisible: boolean;
  submitLabel: string;
  onSubmit: (type: string, visible: boolean) => Promise<boolean>;
  onReverse?: () => Promise<boolean>;
  onDelete?: () => Promise<void>;
  onCancel: () => void;
}) {
  const [type, setType] = useState(initialType);
  const [visible, setVisible] = useState(initialVisible);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const isEdit = submitLabel === "保存";
  const dirty = type.trim() !== initialType || visible !== initialVisible;
  const submit = async () => {
    const t = type.trim();
    if (!t || busy || (isEdit && !dirty)) return;
    setBusy(true);
    await onSubmit(t, visible);
    setBusy(false);
  };

  return (
    <div className="space-y-2">
      <div className="text-[12px] font-medium text-text">{title}</div>
      <input
        ref={inputRef}
        value={type}
        onChange={(e) => setType(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (isComposingEnter(e)) return;
            void submit();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
        maxLength={TYPE_MAX}
        placeholder="关系，可自己写（最多 20 字）"
        className="w-full h-8 px-2 rounded-md border border-border bg-panel text-[12.5px] outline-none focus:border-brand"
      />
      <div className="flex flex-wrap gap-1">
        {REL_SUGGESTIONS.map((s) => (
          <button
            key={s}
            onClick={() => setType(s)}
            className={`px-1.5 h-5 rounded text-[11px] border ${
              type === s
                ? "border-brand text-brand bg-brand-soft"
                : "border-border-soft text-text-soft hover:border-brand hover:text-brand"
            }`}
          >
            {s}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-1.5 text-[11.5px] text-text-soft cursor-pointer select-none">
        <Checkbox
          checked={!visible}
          onChange={(checked) => setVisible(!checked)}
          size="sm"
        />
        暗线（读者还不知道；AI 续写只会写成潜台词）
      </label>
      <div className="flex items-center gap-1.5 pt-1">
        {onReverse && (
          <button
            onClick={() => void onReverse()}
            className="h-7 px-2 rounded-md border border-border text-[11.5px] text-text-soft hover:text-brand hover:border-brand"
            title="交换箭头方向"
          >
            ⇄ 反向
          </button>
        )}
        {onDelete &&
          (confirmDel ? (
            <span className="flex items-center gap-1 text-[11px]">
              <button className="text-danger hover:underline" onClick={() => void onDelete()}>
                确认删除
              </button>
              <button className="text-text-mute" onClick={() => setConfirmDel(false)}>
                取消
              </button>
            </span>
          ) : (
            <button
              onClick={() => setConfirmDel(true)}
              className="h-7 px-2 rounded-md text-[11.5px] text-text-mute hover:text-danger"
            >
              删除
            </button>
          ))}
        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={onCancel} className="h-7 px-2 text-[11.5px] text-text-mute hover:text-text">
            关闭
          </button>
          <button
            onClick={() => void submit()}
            disabled={!type.trim() || busy || (isEdit && !dirty)}
            className="h-7 px-3 rounded-md bg-brand text-white text-[11.5px] hover:bg-brand-strong disabled:opacity-50"
          >
            {busy ? "…" : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-text-mute">
      {REL_KINDS.map((k) => (
        <span key={k.label} className="flex items-center gap-1">
          <span className="w-3 h-0.5 rounded-full" style={{ background: k.color }} />
          {k.label}
        </span>
      ))}
      <span className="flex items-center gap-1">
        <span className="w-3 h-0.5 rounded-full" style={{ background: DEFAULT_EDGE }} />
        其它
      </span>
      <span className="flex items-center gap-1">
        <span className="w-3 border-t border-dashed border-text-mute" />
        暗线
      </span>
    </div>
  );
}

/** 不拖线也能加关系（键盘用户 / 两个人在图上离得很远时） */
function AddRelationForm({
  characters,
  onCreate,
}: {
  characters: CharacterSummary[];
  onCreate: (i: CreateInput) => Promise<boolean>;
}) {
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [type, setType] = useState("");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const suggestWrapRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const options = characters.map((c) => ({ value: c.id, label: c.name }));

  useEffect(() => {
    if (!suggestOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!suggestWrapRef.current?.contains(e.target as Node)) {
        setSuggestOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [suggestOpen]);

  const filteredSuggestions = useMemo(() => {
    const q = type.trim();
    if (!q) return REL_SUGGESTIONS;
    const matched = REL_SUGGESTIONS.filter((s) => s.includes(q));
    return matched.length > 0 ? matched : REL_SUGGESTIONS;
  }, [type]);

  const submit = async () => {
    const t = type.trim();
    if (!fromId || !toId || !t || busy) return;
    setBusy(true);
    setSuggestOpen(false);
    const ok = await onCreate({ fromId, toId, type: t, visible: !hidden });
    setBusy(false);
    if (ok) {
      setType("");
      setHidden(false);
    }
  };

  return (
    <div className="flex items-center gap-1 flex-nowrap min-w-0">
      <Select
        value={fromId}
        onChange={setFromId}
        size="sm"
        options={[{ value: "", label: "角色 A" }, ...options.filter((o) => o.value !== toId)]}
        className="w-[78px] shrink-0"
      />
      <span className="text-[11px] text-text-mute shrink-0">→</span>
      <Select
        value={toId}
        onChange={setToId}
        size="sm"
        options={[{ value: "", label: "角色 B" }, ...options.filter((o) => o.value !== fromId)]}
        className="w-[78px] shrink-0"
      />
      <div ref={suggestWrapRef} className="relative flex-1 min-w-0 max-w-[180px]">
        <input
          value={type}
          onFocus={() => setSuggestOpen(true)}
          onChange={(e) => {
            setType(e.target.value);
            setSuggestOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setSuggestOpen(false);
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              if (isComposingEnter(e)) return;
              void submit();
            }
          }}
          placeholder="关系（如 师徒）"
          title="关系类型可以自己写，最多 20 字；下拉里只是常用建议"
          maxLength={TYPE_MAX}
          className="w-full h-7 px-2 rounded-md border border-border bg-panel text-[12px] outline-none focus:border-brand"
        />
        {suggestOpen && (
          <div className="absolute left-0 bottom-full mb-1 z-50 w-[180px] max-h-[220px] overflow-y-auto bg-panel border border-border rounded-lg shadow-lg py-1">
            {filteredSuggestions.map((s) => {
              const active = s === type.trim();
              return (
                <button
                  key={s}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setType(s);
                    setSuggestOpen(false);
                  }}
                  className={`w-full h-7 px-2.5 flex items-center justify-between text-[12px] text-left transition-colors ${
                    active
                      ? "bg-brand-soft/60 text-brand font-medium"
                      : "text-text hover:bg-bg"
                  }`}
                >
                  <span className="truncate">{s}</span>
                  {active && <span className="text-[11px] text-brand shrink-0">✓</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <label className="flex items-center gap-1 text-[11px] text-text-soft cursor-pointer select-none whitespace-nowrap shrink-0">
        <Checkbox
          checked={hidden}
          onChange={setHidden}
          size="sm"
        />
        暗线
      </label>
      <button
        onClick={() => void submit()}
        disabled={!fromId || !toId || !type.trim() || busy}
        className="h-7 px-2.5 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong disabled:opacity-50 whitespace-nowrap shrink-0"
      >
        {busy ? "…" : "添加"}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 列表视图
// ---------------------------------------------------------------------------

/** 按角色分组列关系：人再多也不会压字，是关系图在大规模下的可读性兜底 */
function RelationListView({
  characters,
  relations,
  loadError,
  onRetry,
  onOpen,
  onRemove,
}: {
  characters: CharacterSummary[];
  relations: CharacterRelationDTO[] | null;
  loadError: string | null;
  onRetry: () => void;
  onOpen: (id: string) => void;
  onRemove: (id: string) => Promise<boolean>;
}) {
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const grouped = useMemo(() => {
    const ids = new Set(characters.map((c) => c.id));
    const map = new Map<string, Array<{ rel: CharacterRelationDTO; other: string; outgoing: boolean }>>();
    (relations ?? [])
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
    <div className="rounded-lg border border-border-soft bg-bg/40 p-2 space-y-2 overflow-auto">
      {withRels.map(({ c, rels }) => (
        <div key={c.id} className="text-[12px]">
          <button onClick={() => onOpen(c.id)} className="font-medium text-text hover:text-brand hover:underline">
            {c.name}
          </button>
          <span className="ml-1 text-[10.5px] text-text-mute">{rels.length} 条</span>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {rels.map(({ rel, other, outgoing }) => {
              const key = `${rel.id}-${outgoing ? "out" : "in"}`;
              return (
                <span
                  key={key}
                  className="group inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] border border-border-soft bg-panel text-text-soft"
                  style={{ borderLeftWidth: 3, borderLeftColor: relColor(rel.type) }}
                >
                  {outgoing ? `—${rel.type}→ ` : `←${rel.type}— `}
                  {other}
                  {!rel.visible && <span className="text-[10px] text-text-mute">暗</span>}
                  {pendingDelete === key ? (
                    <>
                      <button className="text-danger hover:underline" onClick={() => void onRemove(rel.id)}>
                        删除
                      </button>
                      <button className="text-text-mute" onClick={() => setPendingDelete(null)}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => setPendingDelete(key)}
                      aria-label={`删除关系：${rel.fromName} ${rel.type} ${rel.toName}`}
                      className="text-text-mute opacity-40 group-hover:opacity-100 hover:text-danger"
                    >
                      ×
                    </button>
                  )}
                </span>
              );
            })}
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
