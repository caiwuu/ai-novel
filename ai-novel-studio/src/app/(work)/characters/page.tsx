"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { SubNav } from "@/components/SubNav";
import { IconPlus, IconLightning, IconBookmark } from "@/components/icons";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToolsHost } from "@/components/tools/ToolsHost";
import {
  apiCharacters,
  apiIssues,
  apiRelations,
  apiReports,
  type AnalysisReportDTO,
  type CharacterAppearanceItem,
  type CharacterRelationDTO,
  type CharacterSummary,
  type ConsistencyIssueDTO,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { relativeTime, ROLE_DECOR } from "@/lib/format";
import { CharacterArcCard } from "@/components/CharacterArcCard";
import {
  CharacterEditorDialog,
  DeleteCharacterDialog,
} from "@/components/CharacterEditor";

/**
 * 一致性面板的三种"没有问题"必须区分开：从没体检过 / 体检过且干净 / 请求失败。
 * 只有中间那种才配显示绿色 ✓，否则就是在给用户虚假保证。
 */
type ConsistencyState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      issues: ConsistencyIssueDTO[];
      /** null = 这部作品从未跑过全文体检 */
      report: AnalysisReportDTO | null;
    };

export default function CharactersPage() {
  return (
    <Suspense fallback={<LoadingShell hint="正在加载人物…" />}>
      <CharactersInner />
    </Suspense>
  );
}

function CharactersInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const workId = searchParams.get("work");
  // 跨页定位约定：?active=<characterId>（/people、写作页右栏都走这个参数）
  const urlActive = searchParams.get("active");
  const [list, setList] = useState<CharacterSummary[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<"create" | "edit" | null>(null);
  const [deleting, setDeleting] = useState<CharacterSummary | null>(null);
  // 角色一致性：scope=character 的 ConsistencyIssue + 最近一次体检报告（M4 产物）
  const [consistency, setConsistency] = useState<ConsistencyState>({
    kind: "loading",
  });
  const [consistencyTick, setConsistencyTick] = useState(0);
  // AI 批量生成导入后 +1，触发列表静默重拉（否则要手动刷新页面才能看到）
  const [reloadTick, setReloadTick] = useState(0);
  const appliedActiveRef = useRef<string | null>(null);
  const { open: openTool, host: toolsHost } = useToolsHost({
    defaultWorkId: workId ?? undefined,
    onImported: () => setReloadTick((t) => t + 1),
  });

  useEffect(() => {
    if (!workId) return;
    let alive = true;
    // 静默重拉（reloadTick > 0）不清空列表/选中项，避免闪烁
    if (reloadTick === 0) {
      setList(null);
      setActiveId(null);
    }
    setError(null);
    apiCharacters
      .list(workId)
      .then((rows) => {
        if (!alive) return;
        setList(rows);
        if (reloadTick === 0) {
          const target =
            urlActive && rows.some((r) => r.id === urlActive) ? urlActive : null;
          if (target) appliedActiveRef.current = target;
          setActiveId(target ?? rows[0]?.id ?? null);
        } else {
          // AI 批量生成把 0 个角色变成 N 个时，中栏不该还停在"选择左侧角色"
          setActiveId((cur) => cur ?? rows[0]?.id ?? null);
        }
      })
      .catch((e) => {
        if (!alive) return;
        setError(formatApiError(e, { fallback: "人物列表加载失败" }));
        setList([]);
      });
    return () => {
      alive = false;
    };
    // active 只在首次加载时消费，之后由下面的 effect 跟随 URL 变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId, reloadTick]);

  // URL 上的 active 变了（同页面内再次跳转，组件不会重新挂载）也要跟过去。
  // 每个值只消费一次，否则保存后 list 换引用会把用户手选的角色弹回 URL 指定的那个。
  useEffect(() => {
    if (!urlActive || !list) return;
    if (appliedActiveRef.current === urlActive) return;
    if (!list.some((r) => r.id === urlActive)) return;
    appliedActiveRef.current = urlActive;
    setActiveId(urlActive);
  }, [urlActive, list]);

  // 未解决的 character 类 issue + 最近一次体检报告：后者用于区分"没体检过"和"体检过没问题"
  useEffect(() => {
    if (!workId) return;
    let alive = true;
    setConsistency({ kind: "loading" });
    Promise.all([
      apiIssues.listByWork(workId, { scope: "character", resolved: false }),
      apiReports.latest(workId),
    ])
      .then(([rows, report]) => {
        if (alive) {
          setConsistency({ kind: "ready", issues: rows, report: report ?? null });
        }
      })
      .catch((e) => {
        if (alive) {
          setConsistency({
            kind: "error",
            message: formatApiError(e, { fallback: "一致性数据加载失败" }),
          });
        }
      });
    return () => {
      alive = false;
    };
  }, [workId, consistencyTick]);

  const active = useMemo(
    () => list?.find((c) => c.id === activeId) ?? null,
    [list, activeId],
  );

  const activeIssues = useMemo(() => {
    if (consistency.kind !== "ready" || !activeId) return [];
    return consistency.issues.filter((i) => i.scopeId === activeId);
  }, [consistency, activeId]);

  /**
   * 选中态写回 URL，让刷新 / 分享链接 / 从别处再跳过来都落到同一个人身上。
   * 用 replace 而非 push：master-detail 里每选一个人就压一条历史，
   * 用户想退出这一页得连按十几次后退。
   */
  const selectCharacter = (id: string) => {
    setActiveId(id);
    appliedActiveRef.current = id;
    if (workId) {
      router.replace(`/characters?work=${workId}&active=${id}`, {
        scroll: false,
      });
    }
  };

  if (!workId) {
    return <NoWorkShell />;
  }
  if (list === null) {
    return <LoadingShell hint="正在加载人物…" />;
  }
  if (error) {
    // 失败态不能复用 loading 壳（灰色居中文字看起来仍像在加载），得给出重试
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

  const handleSaved = (saved: CharacterSummary) => {
    setList((prev) => {
      if (!prev) return [saved];
      const idx = prev.findIndex((c) => c.id === saved.id);
      if (idx === -1) return [...prev, saved];
      const next = [...prev];
      next[idx] = saved;
      return next;
    });
    setActiveId(saved.id);
    setEditorMode(null);
  };

  const handleDeleted = (id: string) => {
    setList((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
    if (activeId === id) {
      const fallback = list.find((c) => c.id !== id);
      setActiveId(fallback?.id ?? null);
    }
    setDeleting(null);
  };

  const heroCount = list.filter((c) => c.roleType === "hero" || c.roleType === "heroine").length;
  const otherCount = list.length - heroCount;

  return (
    <div className="flex-1 flex flex-col min-h-0 gap-2 p-2">
      <SubNav
        hint={`${list.length} 个角色 · 主角 ${heroCount} / 配角 ${otherCount}`}
      />

      <div className="flex-1 grid grid-cols-12 gap-2 min-h-0">
        {/* 左：人物列表 */}
        <aside className="col-span-3 bg-panel rounded-xl shadow-sm flex flex-col overflow-hidden">
          <div className="p-3 border-b border-border-soft space-y-2">
            <button
              onClick={() => setEditorMode("create")}
              className="w-full flex items-center justify-center gap-1.5 h-9 rounded-lg bg-brand text-white text-[13px] font-medium hover:bg-brand-strong"
            >
              <IconPlus width={14} height={14} />
              新建人物
            </button>
            <button
              onClick={() => openTool("character_batch", workId)}
              className="w-full flex items-center justify-center gap-1.5 h-9 rounded-lg border border-border bg-bg text-text text-[13px] font-medium hover:border-brand hover:text-brand"
            >
              <IconLightning width={14} height={14} />
              AI 批量生成
            </button>
          </div>
          <ScrollArea className="flex-1 min-h-0" viewportClassName="p-2">
            <div className="space-y-1">
              {list.length === 0 && (
                <div className="py-10 text-center text-text-mute text-[12px]">
                  还没有角色，点击上方按钮创建第一个角色。
                </div>
              )}
              {list.map((c) => {
                const decor = ROLE_DECOR[c.roleType];
                const isActive = c.id === activeId;
                return (
                  <button
                    key={c.id}
                    onClick={() => selectCharacter(c.id)}
                    className={`w-full flex items-center gap-2.5 p-2 rounded-lg text-left transition-colors ${
                      isActive ? "bg-brand-soft" : "hover:bg-bg"
                    }`}
                  >
                    <div
                      className={`w-9 h-9 rounded-lg bg-gradient-to-br ${decor.gradient} shrink-0 grid place-items-center text-white text-[14px] font-semibold drop-shadow-sm`}
                    >
                      {c.name.slice(0, 1)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[13px] font-medium text-text truncate">
                          {c.name}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded ${decor.tagColor}`}
                        >
                          {decor.label}
                        </span>
                      </div>
                      <div className="text-[11px] text-text-mute truncate">
                        {c.intro ?? "—"}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </ScrollArea>
        </aside>

        {/* 中：详情 */}
        <main className="col-span-6 bg-panel rounded-xl shadow-sm overflow-hidden flex flex-col">
          {active ? (
            <CharacterDetail
              c={active}
              workId={workId}
              onArcSaved={handleSaved}
              onEdit={() => setEditorMode("edit")}
              onDelete={() => setDeleting(active)}
            />
          ) : (
            <div className="flex-1 grid place-items-center text-text-mute text-[13px]">
              选择左侧角色查看详情
            </div>
          )}
        </main>

        {/* 右：AI 一致性 + 出场记录 */}
        <aside className="col-span-3 flex flex-col gap-2 min-h-0">
          <div className="bg-panel rounded-xl shadow-sm p-4">
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-1.5">
                <IconLightning width={14} height={14} className="text-brand" />
                <span className="text-[13px] font-semibold">AI 一致性</span>
              </div>
              <Link
                href={`/analyze?work=${workId}`}
                className="text-[11px] text-brand hover:underline"
              >
                体检报告 →
              </Link>
            </div>
            {consistency.kind === "loading" ? (
              <p className="text-[12px] text-text-mute">加载中…</p>
            ) : consistency.kind === "error" ? (
              <p className="text-[12px] text-danger leading-relaxed">
                {consistency.message}
                <button
                  onClick={() => setConsistencyTick((t) => t + 1)}
                  className="ml-1 text-brand hover:underline"
                >
                  重试
                </button>
              </p>
            ) : !active ? (
              <p className="text-[12px] text-text-mute leading-relaxed">
                选中左侧角色查看 AI 检测出的角色一致性问题。
              </p>
            ) : consistency.report === null ? (
              <p className="text-[12px] text-text-mute leading-relaxed">
                这部作品还没做过一致性体检，无法判断该角色是否存在问题。
                <Link
                  href={`/analyze?work=${workId}`}
                  className="ml-1 text-brand hover:underline"
                >
                  去体检 →
                </Link>
              </p>
            ) : activeIssues.length === 0 ? (
              <p className="text-[12px] text-text-mute leading-relaxed">
                <span className="text-success">✓</span> 未发现该角色的一致性问题
                <span className="text-text-mute">
                  （基于 {relativeTime(consistency.report.generatedAt)}的体检）
                </span>
              </p>
            ) : (
              <>
                <ul className="space-y-2">
                  {activeIssues.slice(0, 5).map((it) => (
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
                      {it.detail && (
                        <div className="text-[11px] text-text-mute leading-relaxed mt-0.5 line-clamp-2">
                          {it.detail}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {/* 截断不说话，用户会以为处理完 5 条就清干净了 */}
                {activeIssues.length > 5 && (
                  <p className="mt-2 text-[11px] text-text-mute">
                    还有 {activeIssues.length - 5} 条，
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
          </div>
          <AppearancesCard
            characterId={active?.id ?? null}
            workId={workId}
          />
        </aside>
      </div>

      {editorMode && (
        <CharacterEditorDialog
          mode={editorMode}
          workId={workId}
          initial={editorMode === "edit" ? (active ?? undefined) : undefined}
          onClose={() => setEditorMode(null)}
          onSaved={handleSaved}
        />
      )}
      {deleting && (
        <DeleteCharacterDialog
          character={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => handleDeleted(deleting.id)}
        />
      )}
      {toolsHost}
    </div>
  );
}

function CharacterDetail({
  c,
  workId,
  onArcSaved,
  onEdit,
  onDelete,
}: {
  c: CharacterSummary;
  workId: string;
  onArcSaved: (c: CharacterSummary) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const decor = ROLE_DECOR[c.roleType];

  return (
    <ScrollArea className="flex-1 min-h-0">
      {/* 顶部头像区 */}
      <div className="p-5 flex items-start gap-4 border-b border-border-soft">
        <div
          className={`w-20 h-20 rounded-2xl bg-gradient-to-br ${decor.gradient} grid place-items-center text-white text-[32px] font-semibold drop-shadow shrink-0`}
        >
          {c.name.slice(0, 1)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-[20px] font-semibold">{c.name}</h1>
            <span className={`text-[11px] px-2 py-0.5 rounded ${decor.tagColor}`}>
              {decor.label}
            </span>
          </div>
          <div className="text-[13px] text-text-soft">
            {c.age != null ? `${c.age} 岁` : "年龄未填"}
            {c.aliases.length > 0 && ` · 又名 ${c.aliases.slice(0, 2).join(" / ")}`}
          </div>
        </div>
        <div className="flex flex-col gap-1.5 shrink-0">
          <button
            onClick={onEdit}
            className="px-3 h-8 rounded-md bg-bg hover:bg-border text-[12px] text-text-soft"
          >
            编辑
          </button>
          <button
            onClick={onDelete}
            className="px-3 h-8 rounded-md bg-bg hover:bg-danger/10 hover:text-danger text-[12px] text-text-mute"
          >
            删除
          </button>
        </div>
      </div>

      {/* 四个核心字段直接在这里改（失焦 / 停笔 0.8s 自动保存）。
          之前是只读卡片 + 编辑弹窗，弹窗里 1000 字的简介只给三行高的输入框 */}
      <div className="p-5 grid grid-cols-2 gap-3">
        <InlineField
          key={`intro-${c.id}`}
          c={c}
          field="intro"
          label="人物简介"
          placeholder="身份、处境、一个具体的反差点"
          max={1000}
          className="col-span-2"
          onSaved={onArcSaved}
        />
        <InlineField
          key={`desire-${c.id}`}
          c={c}
          field="desire"
          label="想要什么（欲望 / 目标）"
          placeholder="他要什么，为什么非要不可"
          max={500}
          onSaved={onArcSaved}
        />
        <InlineField
          key={`flaw-${c.id}`}
          c={c}
          field="flaw"
          label="内心缺陷"
          placeholder="会让他做错事的弱点；一致性体检靠它判断是否 OOC"
          max={500}
          onSaved={onArcSaved}
        />
        <InlineField
          key={`arc-${c.id}`}
          c={c}
          field="arc"
          label="成长弧线（从哪里走到哪里）"
          placeholder="如：从只信死人 → 学会向活人求助"
          max={1000}
          className="col-span-2"
          onSaved={onArcSaved}
        />
        {/* key=c.id：切角色时重置卡片里的编辑态 */}
        <CharacterArcCard key={c.id} c={c} workId={workId} onSaved={onArcSaved} />
        <CharacterRelations key={`rel-${c.id}`} c={c} workId={workId} />
      </div>
    </ScrollArea>
  );
}

/** 可直接编辑的字段：停笔 0.8s 或失焦即保存，空值存为 null */
function InlineField({
  c,
  field,
  label,
  placeholder,
  max,
  className = "",
  onSaved,
}: {
  c: CharacterSummary;
  field: "intro" | "desire" | "flaw" | "arc";
  label: string;
  placeholder: string;
  max: number;
  className?: string;
  onSaved: (c: CharacterSummary) => void;
}) {
  const [value, setValue] = useState(c[field] ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const savedRef = useRef(c[field] ?? "");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  // 高度跟内容走，长简介不用在三行小框里滚
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 44)}px`;
  }, [value]);

  const save = async (v: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const next = v.trim();
    if (next === savedRef.current.trim()) return;
    setState("saving");
    try {
      const updated = await apiCharacters.update(c.id, {
        [field]: next.length ? next : null,
      } as never);
      savedRef.current = next;
      setState("saved");
      onSaved(updated);
    } catch {
      setState("error");
    }
  };

  // 切走角色 / 离开页面时还有没存的改动：立即存，不能随组件卸载丢掉
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(
    () => () => {
      if (timerRef.current) void saveRef.current(valueRef.current);
    },
    [],
  );

  return (
    <div
      className={`rounded-lg border border-border bg-bg/30 p-3 focus-within:border-brand transition-colors ${className}`}
    >
      <div className="flex items-center text-[11px] text-text-mute mb-1">
        {label}
        <span className="ml-auto">
          {state === "saving"
            ? "保存中…"
            : state === "saved"
              ? "已保存"
              : state === "error"
                ? <span className="text-danger">保存失败，改一下再试</span>
                : `${value.length}/${max}`}
        </span>
      </div>
      <textarea
        ref={taRef}
        value={value}
        maxLength={max}
        placeholder={placeholder}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          setState("idle");
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => void save(v), 800);
        }}
        onBlur={() => void save(value)}
        rows={2}
        className="w-full bg-transparent text-[12.5px] text-text leading-relaxed resize-none outline-none placeholder:text-text-mute"
      />
    </div>
  );
}

/** 这个角色的所有关系：之前人物页完全看不到，得跑去构思页的关系图里找 */
function CharacterRelations({ c, workId }: { c: CharacterSummary; workId: string }) {
  const [rels, setRels] = useState<CharacterRelationDTO[] | null>(null);
  useEffect(() => {
    let alive = true;
    apiRelations
      .list(workId)
      .then((rs) => {
        if (alive) setRels(rs.filter((r) => r.fromId === c.id || r.toId === c.id));
      })
      .catch(() => {
        if (alive) setRels([]);
      });
    return () => {
      alive = false;
    };
  }, [c.id, workId]);

  return (
    <div className="rounded-lg border border-border bg-bg/30 p-3 col-span-2">
      <div className="flex items-center text-[11px] text-text-mute mb-1.5">
        人物关系
        <Link
          href={`/compose?work=${workId}`}
          className="ml-auto text-brand hover:underline"
        >
          在关系图里编辑 →
        </Link>
      </div>
      {rels === null ? (
        <div className="text-[12px] text-text-mute">加载中…</div>
      ) : rels.length === 0 ? (
        <div className="text-[12px] text-text-mute">还没有和其他人物的关系。</div>
      ) : (
        <ul className="space-y-1">
          {rels.map((r) => {
            const out = r.fromId === c.id;
            return (
              <li key={r.id} className="text-[12.5px] text-text-soft">
                {out ? (
                  <>
                    → <span className="text-text">{r.toName}</span>：{r.type}
                  </>
                ) : (
                  <>
                    ← <span className="text-text">{r.fromName}</span>：{r.type}
                  </>
                )}
                {!r.visible && <span className="ml-1 text-[11px] text-text-mute">（暗线）</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function NoWorkShell() {
  return (
    <div className="flex-1 grid place-items-center p-8">
      <div className="max-w-sm text-center">
        <h2 className="text-[18px] font-semibold mb-2">需要先选择一部作品</h2>
        <p className="text-[13px] text-text-mute mb-5 leading-relaxed">
          人物库按作品维度展示。请从「我的小说」选择作品后，从写作页跳转过来，或直接使用 URL 参数 <code>?work=...</code>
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

/** C5.4 出场记录：CharacterAppearance 真数据（正文保存时文本匹配自动维护） */
function AppearancesCard({
  characterId,
  workId,
}: {
  characterId: string | null;
  workId: string | null;
}) {
  const [rows, setRows] = useState<CharacterAppearanceItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!characterId) {
      setRows(null);
      setLoadError(null);
      return;
    }
    let alive = true;
    setRows(null);
    setLoadError(null);
    apiCharacters
      .appearances(characterId)
      .then((r) => alive && setRows(r))
      .catch((e) => {
        // 拉取失败不能渲染成"没有出场记录"——那是两种完全不同的结论
        if (alive) {
          setLoadError(formatApiError(e, { fallback: "出场记录加载失败" }));
        }
      });
    return () => {
      alive = false;
    };
  }, [characterId]);

  const STATUS_LABEL: Record<string, { label: string; cls: string }> = {
    done: { label: "已完成", cls: "text-success" },
    writing: { label: "正在写", cls: "text-brand" },
    draft: { label: "草稿", cls: "text-text-mute" },
    planned: { label: "待规划", cls: "text-warn" },
  };

  return (
    <div className="bg-panel rounded-xl shadow-sm p-4 flex-1 min-h-0 flex flex-col">
      <div className="flex items-center gap-1.5 mb-2.5">
        <IconBookmark width={14} height={14} className="text-text-soft" />
        <span className="text-[13px] font-semibold">出场记录</span>
        {rows && rows.length > 0 && (
          <span className="ml-auto text-[11px] text-text-mute">
            共 {rows.length} 章
          </span>
        )}
      </div>
      {!characterId ? (
        <p className="text-[12px] text-text-mute">选中角色后显示出场章节。</p>
      ) : loadError ? (
        <p className="text-[12px] text-danger leading-relaxed">{loadError}</p>
      ) : rows === null ? (
        <p className="text-[12px] text-text-mute">加载中…</p>
      ) : rows.length === 0 ? (
        <p className="text-[12px] text-text-mute leading-relaxed">
          尚未在正文中识别到出场（保存章节正文后自动统计；简称请在角色「别名」中补充）。
        </p>
      ) : (
        <ScrollArea className="flex-1 min-h-0" viewportClassName="pr-1">
          <ul className="space-y-1">
            {rows.map((r) => {
              const st = STATUS_LABEL[r.status] ?? STATUS_LABEL.draft;
              return (
                <li key={r.chapterId}>
                  <Link
                    href={`/write?work=${workId}&chapter=${r.chapterId}`}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-bg text-[12px] transition-colors"
                  >
                    <span className="text-text font-medium shrink-0">
                      第{r.number}章
                    </span>
                    <span className="flex-1 truncate text-text-soft">
                      {r.title}
                    </span>
                    <span className="text-[10.5px] text-text-mute shrink-0">
                      ×{r.count}
                    </span>
                    <span className={`text-[10.5px] shrink-0 ${st.cls}`}>
                      {st.label}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      )}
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
