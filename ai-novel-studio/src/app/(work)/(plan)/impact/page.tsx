"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ImpactItem, ImpactLevel, ImpactRunDetail, ImpactRunSummary, ImpactVerdict } from "@ai-novel/shared";
import { SubNavHint } from "@/components/SubNav";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { apiAiTasks, apiChapters, apiImpact, type ChapterSummary } from "@/lib/api";
import { chapterLabel } from "@/lib/chapter-label";
import { formatApiError } from "@/lib/format-error";
import { relativeTime } from "@/lib/format";

const NONE = "__none__";
const POLL_MS = 1500;
const isLive = (r: { status: string } | null) => r?.status === "pending" || r?.status === "running";

const LEVELS: Array<{ id: ImpactLevel; title: string; hint: string; dot: string }> = [
  { id: "direct", title: "必须改", hint: "原文和改动后的事实矛盾", dot: "bg-danger" },
  { id: "indirect", title: "可能要改", hint: "还说得通，但依据或铺垫变弱了", dot: "bg-warn" },
];

/** 改动影响：写下想改什么 → 逐章读原文 → 列出要跟着改的段落 */
export default function ImpactPage() {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const workId = search.get("work") ?? "";
  const runId = search.get("run");

  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [runs, setRuns] = useState<ImpactRunSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [run, setRun] = useState<ImpactRunDetail | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const [ask, setAsk] = useState("");
  const [chapterId, setChapterId] = useState(NONE);
  const [paras, setParas] = useState<{ chapterId: string; list: string[] } | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const openRun = useCallback((id: string | null) => {
    const q = new URLSearchParams({ work: workId });
    if (id) q.set("run", id);
    router.replace(`${pathname}?${q}`, { scroll: false });
  }, [pathname, router, workId]);

  const loadRuns = useCallback(() => apiImpact.list(workId).then(setRuns), [workId]);

  useEffect(() => {
    if (!workId) return;
    let alive = true;
    setLoadError(null);
    Promise.all([apiChapters.listByWork(workId), apiImpact.list(workId)])
      .then(([c, r]) => { if (alive) { setChapters(c.chapters); setRuns(r); } })
      .catch((e) => { if (alive) setLoadError(formatApiError(e, { fallback: "加载失败" })); });
    return () => { alive = false; };
  }, [workId]);

  // 打开某次分析；没跑完就一直查到终态
  useEffect(() => {
    if (!runId) { setRun(null); setRunError(null); return; }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let misses = 0;
    setRun((r) => (r?.id === runId ? r : null));
    setRunError(null);
    const tick = async () => {
      try {
        const d = await apiImpact.detail(runId);
        if (!alive) return;
        misses = 0;
        setRun(d);
        if (isLive(d)) timer = setTimeout(() => void tick(), POLL_MS);
        else void loadRuns().catch(() => {});
      } catch (e) {
        if (!alive) return;
        // 偶尔一次断网不算失败，连着几次才停
        if (++misses < 5) timer = setTimeout(() => void tick(), POLL_MS * 2);
        else setRunError(formatApiError(e, { fallback: "读取结果失败" }));
      }
    };
    void tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [runId, loadRuns]);

  useEffect(() => {
    setPicked([]);
    setParas(null);
    if (chapterId === NONE) return;
    let alive = true;
    apiImpact.paragraphs(chapterId)
      .then((r) => { if (alive) setParas({ chapterId, list: r.paragraphs }); })
      .catch((e) => { if (alive) setFormError(formatApiError(e, { fallback: "本章正文加载失败" })); });
    return () => { alive = false; };
  }, [chapterId]);

  const written = useMemo(() => chapters.filter((c) => c.wordCount > 0), [chapters]);

  const submit = async () => {
    setSubmitting(true);
    setFormError(null);
    try {
      const { id } = await apiImpact.create(workId, {
        ask: ask.trim(),
        ...(chapterId !== NONE ? { chapterId, paragraphs: picked } : {}),
      });
      openRun(id);
      void loadRuns().catch(() => {});
    } catch (e) {
      setFormError(formatApiError(e, { fallback: "没能开始分析，请重试" }));
    } finally {
      setSubmitting(false);
    }
  };

  if (!workId) {
    return (
      <div className="flex-1 grid place-items-center p-8 text-center">
        <div>
          <h2 className="text-[18px] font-semibold mb-3">先选择一部作品</h2>
          <Link href="/works" className="inline-flex items-center h-9 px-5 rounded-lg bg-brand text-white text-[13px] font-medium hover:bg-brand-strong">打开我的小说</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 gap-2 p-2">
      <SubNavHint>只列出影响，不会改动你的正文</SubNavHint>
      {loadError && <p className="bg-panel rounded-xl px-4 py-3 text-[13px] text-danger">{loadError}</p>}
      <div className="flex-1 min-h-0 grid grid-cols-[360px_minmax(0,1fr)] gap-2">
        <ScrollArea className="min-h-0 bg-panel rounded-xl shadow-sm">
          <div className="p-4 space-y-3">
            <label className="block">
              <span className="text-[14px] font-semibold">你想改什么？</span>
              <textarea
                value={ask}
                onChange={(e) => setAsk(e.target.value)}
                maxLength={1000}
                rows={5}
                placeholder="例如：第 8 章老周没有说出“十六具”这个数字。"
                className="mt-2 w-full resize-y rounded-lg border border-border bg-bg px-3 py-2 text-[13px] leading-relaxed outline-none focus:border-brand"
              />
            </label>
            <p className="text-[12px] text-text-mute leading-relaxed">写清楚改成什么样，结果会更准。没提到的内容一律当作不变。</p>
            <div>
              <div className="text-[12.5px] text-text-soft mb-1">改在哪一章（可不选）</div>
              <Select
                value={chapterId}
                onChange={setChapterId}
                className="w-full"
                options={[{ value: NONE, label: "不限于某一章" }, ...written.map((c) => ({ value: c.id, label: chapterLabel(c.number, c.title) }))]}
              />
            </div>
            {paras?.chapterId === chapterId && paras.list.length > 0 && (
              <div>
                <div className="text-[12.5px] text-text-soft mb-1">点选要改的段落（可不选）{picked.length > 0 && ` · 已选 ${picked.length} 段`}</div>
                <div className="max-h-[260px] overflow-auto rounded-lg border border-border-soft divide-y divide-border-soft">
                  {paras.list.map((t, i) => {
                    const on = picked.includes(i);
                    return (
                      <button
                        key={i}
                        aria-pressed={on}
                        onClick={() => setPicked((p) => (on ? p.filter((x) => x !== i) : [...p, i]))}
                        className={`block w-full text-left px-3 py-2 text-[12.5px] leading-relaxed ${on ? "bg-brand-soft text-text" : "text-text-soft hover:bg-bg"}`}
                      >
                        {t}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {formError && <p className="text-[12.5px] text-danger">{formError}</p>}
            <button
              onClick={() => void submit()}
              disabled={submitting || ask.trim().length < 4 || written.length === 0}
              className="w-full h-10 rounded-lg bg-brand text-white text-[13.5px] font-medium hover:bg-brand-strong disabled:opacity-50"
            >
              {submitting ? "正在开始…" : "看看会影响哪里"}
            </button>
            <p className="text-[12px] text-text-mute">
              {written.length > 0 ? `会把 ${written.length} 章正文逐章发给 AI 读一遍。` : "这部作品还没有正文。"}
            </p>
            {runs.length > 0 && (
              <div className="pt-3 border-t border-border-soft">
                <div className="text-[12.5px] text-text-soft mb-1.5">之前问过的</div>
                <ul className="space-y-1">
                  {runs.map((r) => (
                    <li key={r.id}>
                      <button
                        onClick={() => openRun(r.id)}
                        aria-current={r.id === runId}
                        className={`w-full text-left rounded-lg px-3 py-2 ${r.id === runId ? "bg-brand-soft" : "hover:bg-bg"}`}
                      >
                        <span className="block text-[12.5px] line-clamp-2">{r.ask}</span>
                        <span className="block text-[11.5px] text-text-mute mt-0.5">{runLabel(r)} · {relativeTime(r.createdAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </ScrollArea>

        <ScrollArea className="min-h-0 bg-panel rounded-xl shadow-sm">
          <div className="p-5">
            {!runId ? (
              <div className="max-w-[460px] mx-auto pt-16 text-center">
                <h2 className="text-[16px] font-semibold">改一处，先看清会牵动哪里</h2>
                <p className="mt-2 text-[13px] text-text-soft leading-relaxed">
                  在左边写下想改的事。AI 会逐章读原文，列出要跟着改的段落和理由。它可能漏，也可能多报，最后由你判断。
                </p>
              </div>
            ) : runError ? (
              <p className="text-[13px] text-danger">{runError}</p>
            ) : !run ? (
              <p className="text-[13px] text-text-mute">加载中…</p>
            ) : (
              <Result run={run} workId={workId} onChange={setRun} onRetry={() => setAsk(run.ask)} />
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}

function runLabel(r: ImpactRunSummary): string {
  if (isLive(r)) return "分析中";
  if (r.status === "failed") return "没有完成";
  if (r.status === "cancelled") return "已取消";
  return r.directCount + r.indirectCount === 0 ? "没有发现影响" : `必须改 ${r.directCount} 处 · 可能 ${r.indirectCount} 处`;
}

function Result({ run, workId, onChange, onRetry }: {
  run: ImpactRunDetail;
  workId: string;
  onChange: (r: ImpactRunDetail) => void;
  onRetry: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const out = run.output;

  const mark = async (item: ImpactItem, verdict: ImpactVerdict | null) => {
    setError(null);
    try {
      onChange(await apiImpact.feedback(run.id, { itemId: item.id, verdict }));
    } catch (e) {
      setError(formatApiError(e, { fallback: "标记没有保存上" }));
    }
  };

  const verdicts = out?.feedback?.verdicts ?? {};
  const judged = Object.keys(verdicts).length;

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-[16px] font-semibold leading-relaxed whitespace-pre-wrap">{run.ask}</h1>
        {run.change && (
          <p className="mt-1 text-[12.5px] text-text-mute">
            改在{chapterLabel(run.change.chapterNumber, run.change.chapterTitle)}
            {run.change.paragraphs.length > 0 && `，选了 ${run.change.paragraphs.length} 段`}
          </p>
        )}
      </header>

      {isLive(run) && (
        <div className="rounded-lg bg-bg px-4 py-3" role="status">
          <div className="flex items-center text-[13px]">
            <span>{run.status === "pending" ? "排队中…" : run.progress < 35 ? "正在通读，记下每章讲了什么…" : run.progress <= 40 ? "正在推演改动的后果…" : "正在逐章核对原文…"}</span>
            <button
              disabled={cancelling}
              onClick={() => { setCancelling(true); apiAiTasks.cancel(run.id).catch((e) => { setCancelling(false); setError(formatApiError(e, { fallback: "取消失败" })); }); }}
              className="ml-auto text-[12.5px] text-text-mute hover:text-text disabled:opacity-50"
            >
              {cancelling ? "正在取消…" : "取消"}
            </button>
          </div>
          <div className="mt-2 h-1.5 rounded-full bg-border-soft overflow-hidden"><div className="h-full bg-brand transition-all" style={{ width: `${Math.max(3, run.progress)}%` }} /></div>
          <p className="mt-2 text-[12px] text-text-mute">第一次分析要先给每章写梗概，会慢一些。可以先离开，结果会留在左边的列表里。</p>
        </div>
      )}
      {(run.status === "failed" || run.status === "cancelled") && (
        <div className="rounded-lg bg-bg px-4 py-3 text-[13px]">
          <p className={run.status === "failed" ? "text-danger" : "text-text-soft"}>{run.status === "failed" ? `分析没有完成：${run.error?.message ?? "未知原因"}` : "这次分析已取消。"}</p>
          <button onClick={onRetry} className="mt-1 text-[12.5px] text-brand hover:underline">把这句话填回左边，再试一次</button>
        </div>
      )}
      {error && <p className="text-[12.5px] text-danger">{error}</p>}

      {out && (
        <>
          {out.failedChapters.length > 0 && (
            <p className="rounded-lg border border-danger/40 px-4 py-3 text-[13px] text-danger">
              有 {out.failedChapters.length} 章没读成，下面的结果不包括它们：{out.failedChapters.map((c) => chapterLabel(c.chapterNumber, c.chapterTitle)).join("、")}。
            </p>
          )}
          {out.items.length === 0 && (
            <p className="text-[13.5px]">读了 {out.chapterCount - out.failedChapters.length} 章，没有发现会受影响的地方。</p>
          )}
          {LEVELS.map((lv) => {
            const items = out.items.filter((i) => i.level === lv.id);
            if (!items.length) return null;
            return (
              <section key={lv.id}>
                <h2 className="flex items-center gap-2 text-[14px] font-semibold">
                  <span className={`w-2 h-2 rounded-full ${lv.dot}`} />
                  {lv.title} {items.length} 处
                  <span className="text-[12px] font-normal text-text-mute">{lv.hint}</span>
                </h2>
                <ul className="mt-2 space-y-2">
                  {items.map((i) => <ItemCard key={i.id} item={i} workId={workId} verdict={verdicts[i.id]} onMark={(v) => void mark(i, v)} />)}
                </ul>
              </section>
            );
          })}
          {(out.gone.length > 0 || out.keep.length > 0) && (
            <details className="rounded-lg bg-bg px-4 py-3 text-[13px]">
              <summary className="cursor-pointer text-text-soft">AI 是这样理解这次改动的</summary>
              <div className="mt-2 grid grid-cols-2 gap-4 leading-relaxed">
                <div><div className="font-medium mb-1">不再成立</div><ul className="list-disc pl-4 space-y-1 text-text-soft">{out.gone.map((t, i) => <li key={i}>{t}</li>)}</ul></div>
                <div><div className="font-medium mb-1">照旧</div><ul className="list-disc pl-4 space-y-1 text-text-soft">{out.keep.map((t, i) => <li key={i}>{t}</li>)}</ul></div>
              </div>
              <p className="mt-2 text-[12px] text-text-mute">理解错了的话，把改动写得更具体，再问一次。</p>
            </details>
          )}
          <Missed key={run.id} run={run} onChange={onChange} />
          {judged > 0 && (
            <p className="text-[12.5px] text-text-mute">
              你判断了 {judged} / {out.items.length} 条：确实要改 {Object.values(verdicts).filter((v) => v === "yes").length} 条，不用改 {Object.values(verdicts).filter((v) => v === "no").length} 条。
            </p>
          )}
        </>
      )}
    </div>
  );
}

function ItemCard({ item, workId, verdict, onMark }: {
  item: ImpactItem;
  workId: string;
  verdict: ImpactVerdict | undefined;
  onMark: (v: ImpactVerdict | null) => void;
}) {
  const href = `/write?${new URLSearchParams({ work: workId, chapter: item.chapterId, find: item.paragraphs[0].text.slice(0, 80) })}`;
  const btn = (v: ImpactVerdict, label: string) => (
    <button
      aria-pressed={verdict === v}
      onClick={() => onMark(verdict === v ? null : v)}
      className={`h-7 px-2.5 rounded-md border text-[12px] ${verdict === v ? "border-brand bg-brand-soft text-brand" : "border-border text-text-soft hover:text-text"}`}
    >
      {label}
    </button>
  );
  return (
    <li className={`rounded-lg border border-border-soft px-4 py-3 ${verdict === "no" ? "opacity-60" : ""}`}>
      <div className="flex items-center gap-2">
        <span className="text-[12.5px] font-medium">{chapterLabel(item.chapterNumber, item.chapterTitle)}</span>
        <Link href={href} className="text-[12px] text-brand hover:underline">去正文看</Link>
        <span className="ml-auto flex gap-1.5">{btn("yes", "确实要改")}{btn("no", "不用改")}</span>
      </div>
      <p className="mt-1.5 text-[13px] leading-relaxed">{item.why}</p>
      <blockquote className="mt-2 border-l-2 border-border pl-3 space-y-1 text-[13px] leading-relaxed text-text-soft">
        {item.paragraphs.map((p) => <p key={p.index}><Quoted text={p.text} quote={item.quote} /></p>)}
      </blockquote>
    </li>
  );
}

function Quoted({ text, quote }: { text: string; quote: string | null }) {
  const at = quote ? text.indexOf(quote) : -1;
  if (!quote || at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark className="rounded bg-warn/25 text-text">{quote}</mark>{text.slice(at + quote.length)}</>;
}

/** 漏掉的地方只有作者知道，这是判断“能不能信它”最要紧的一条 */
function Missed({ run, onChange }: { run: ImpactRunDetail; onChange: (r: ImpactRunDetail) => void }) {
  const saved = run.output?.feedback?.missed ?? "";
  const [text, setText] = useState(saved);
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");
  const save = async () => {
    if (text === saved) return;
    setState("saving");
    try {
      onChange(await apiImpact.feedback(run.id, { missed: text }));
      setState("idle");
    } catch {
      setState("error");
    }
  };
  return (
    <label className="block">
      <span className="text-[13.5px] font-semibold">它漏掉了哪里？</span>
      <textarea
        value={text}
        maxLength={4000}
        rows={3}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void save()}
        placeholder="例如：第 12 章结尾那句“多出来的那个人是你”也要改。"
        className="mt-1.5 w-full resize-y rounded-lg border border-border bg-bg px-3 py-2 text-[13px] leading-relaxed outline-none focus:border-brand"
      />
      <span className={`text-[12px] ${state === "error" ? "text-danger" : "text-text-mute"}`}>
        {state === "saving" ? "保存中…" : state === "error" ? "没有保存上，点一下输入框再离开会重试。" : text !== saved ? "离开输入框时自动保存。" : saved ? "已保存。" : ""}
      </span>
    </label>
  );
}
