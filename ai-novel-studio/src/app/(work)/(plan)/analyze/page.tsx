"use client";

import { issueCategoryLabel } from "@/lib/issue-labels";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  IconChart,
  IconLightning,
  IconBookmark,
} from "@/components/icons";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SubNavHint } from "@/components/SubNav";
import { waitForTask } from "@/lib/ai-task-wait";
import { formatApiError } from "@/lib/format-error";
import { chapterLabel } from "@/lib/chapter-label";
import {
  apiAiTasks,
  apiAnalyze,
  apiChapters,
  apiCharacters,
  apiIssues,
  apiReports,
  apiWorks,
  type AnalysisMetric,
  type AnalysisReportDTO,
  type ChapterSummary,
  type CharacterSummary,
  type ConsistencyIssueDTO,
  type WorkDetail,
} from "@/lib/api";

const ISSUE_LEVEL_LABEL: Record<string, { label: string; color: string }> = {
  high: { label: "高", color: "bg-danger text-white" },
  mid: { label: "中", color: "bg-warn text-white" },
  low: { label: "低", color: "bg-text-mute text-white" },
};

/** 与后端 issues.service 的 `take` 一致；命中说明还有没返回的问题 */
const ISSUE_HARD_CAP = 200;

const PACING_LABELS = ["铺垫", "冲突", "爽点", "舒缓"] as const;
/** 图例声明了这 4 种颜色，曲线上的点就必须按 label 上色，否则图例是编的 */
const PACING_COLOR: Record<string, string> = {
  铺垫: "var(--color-brand)",
  冲突: "#fb923c",
  爽点: "#ec4899",
  舒缓: "#60a5fa",
};
const PACING_FALLBACK = "var(--color-brand)";

const countLevel = (rows: ConsistencyIssueDTO[], level: string): number =>
  rows.filter((r) => r.level === level).length;

/** 同类问题归成一组，一行展示、一次清掉 */
interface IssueGroup {
  key: string;
  head: ConsistencyIssueDTO;
  items: ConsistencyIssueDTO[];
  /** 跨章合并组：同一类章节问题出现在 ≥3 章时归成一行，标题按类别重写 */
  merged?: { title: string; chapterCount: number };
}

const LEVEL_RANK: Record<string, number> = { high: 0, mid: 1, low: 2 };
/** 同类章节问题出现在这么多章及以上就合并成一行 */
const MERGE_MIN_CHAPTERS = 3;

/**
 * 归组规则：
 *   1. 章节级（scope=chapter）问题按类别统计涉及章数，≥3 章的整类合并成一行——
 *      真实模型对慢热的书会逐章给出措辞略有不同的"全章以氛围铺陈为主"，
 *      11 条几乎一样的问题只会让作者放弃看这一栏；合并后展开仍能看到每章的具体说法。
 *      合并组的级别取组内最高。
 *   2. 其余按 (level, category, title) 归组（模型在不同处给出同一标题）。
 * 保持原顺序（后端已按 level → createdAt 排好）。
 */
function groupIssues(rows: ConsistencyIssueDTO[]): IssueGroup[] {
  const chapterCats = new Map<string, ConsistencyIssueDTO[]>();
  for (const r of rows) {
    if (r.scope !== "chapter") continue;
    const list = chapterCats.get(r.category) ?? [];
    list.push(r);
    chapterCats.set(r.category, list);
  }
  const mergedCats = new Set(
    [...chapterCats.entries()]
      .filter(([, list]) => new Set(list.flatMap((i) => i.chapterRefs.length ? i.chapterRefs : [i.scopeId])).size >= MERGE_MIN_CHAPTERS)
      .map(([cat]) => cat),
  );

  const map = new Map<string, IssueGroup>();
  for (const r of rows) {
    if (r.scope === "chapter" && mergedCats.has(r.category)) {
      const key = `merged|${r.category}`;
      const hit = map.get(key);
      if (hit) {
        hit.items.push(r);
        if ((LEVEL_RANK[r.level] ?? 3) < (LEVEL_RANK[hit.head.level] ?? 3)) hit.head = r;
      } else {
        map.set(key, { key, head: r, items: [r], merged: { title: "", chapterCount: 0 } });
      }
      continue;
    }
    const key = `${r.level}|${r.category}|${r.title.trim()}`;
    const hit = map.get(key);
    if (hit) hit.items.push(r);
    else map.set(key, { key, head: r, items: [r] });
  }
  const groups = [...map.values()];
  for (const g of groups) {
    if (!g.merged) continue;
    const n = new Set(g.items.flatMap((i) => (i.chapterRefs.length ? i.chapterRefs : [i.scopeId]))).size;
    g.merged = { title: `${issueCategoryLabel(g.head.category)} · ${n} 章`, chapterCount: n };
  }
  // 合并组的级别可能被提升，重新按级别排（同级保持原相对顺序）
  return groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => (LEVEL_RANK[a.g.head.level] ?? 3) - (LEVEL_RANK[b.g.head.level] ?? 3) || a.i - b.i)
    .map((x) => x.g);
}

/**
 * 编排器全程串行：补 digest、逐章 chapter_check、8 个角色、6 条规则、节奏、内核，
 * 单次 LLM 5-8 秒。24 章的书是分钟级，写死"约 30-60 秒"只对三五章的书成立。
 */
function analyzeEtaText(chapterCount: number): string {
  const sec = 30 + chapterCount * 12;
  if (sec <= 90) return "约 1 分钟";
  return `约 ${Math.round(sec / 60)} 分钟起`;
}

/** SSE 等待上限：跟着章节数走，别让中大型作品在固定 150 秒后被"假完成" */
function analyzeDeadlineSeconds(chapterCount: number): number {
  return Math.min(900, Math.max(150, 60 + chapterCount * 20));
}

/**
 * /analyze 全书体检报告页
 *
 * 数据来源（M4）：
 *   - GET /works/:workId/reports/latest  → AnalysisReportDTO 主体
 *   - GET /works/:workId/issues          → 未解决问题列表
 *   - POST /works/:workId/analyze        → 用户点"重新生成"时触发
 *
 * 没有报告时显示生成入口；有报告时按 metrics / pacing / characterActivity / issues 渲染。
 */
export default function AnalyzePage() {
  const search = useSearchParams();
  const workId = search.get("work") ?? "";

  const [work, setWork] = useState<WorkDetail | null>(null);
  const [report, setReport] = useState<AnalysisReportDTO | null>(null);
  const [issues, setIssues] = useState<ConsistencyIssueDTO[]>([]);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [characters, setCharacters] = useState<CharacterSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 拉取失败必须和"确实没有数据"分开：把故障渲染成"没问题、没报告"是最危险的一种假反馈
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reportUnavailable, setReportUnavailable] = useState(false);
  const [issuesUnavailable, setIssuesUnavailable] = useState(false);
  const [issueLimit, setIssueLimit] = useState(8);
  const issueGroups = useMemo(() => groupIssues(issues), [issues]);
  // 「本章目标」是作者自己填的备注，没填不是写作问题。以前它会变成几十条 issue
  // 把体检结果淹掉，现在收成一行提示。
  const missingGoalCount = useMemo(
    () => chapters.filter((c) => !c.goal || !c.goal.trim()).length,
    [chapters],
  );
  // 切作品时先发的慢响应不能覆盖后发的快响应，否则会显示上一本书的报告
  const refreshSeq = useRef(0);

  const refresh = async (id: string) => {
    const seq = ++refreshSeq.current;
    setLoading(true);
    setError(null);
    setNotice(null);
    setLoadError(null);
    setIssueLimit(8);
    const [w, r, iss, chs, chars] = await Promise.allSettled([
      apiWorks.detail(id),
      apiReports.latest(id),
      apiIssues.listByWork(id, { resolved: false }),
      apiChapters.listByWork(id).then((res) => res.chapters),
      apiCharacters.list(id),
    ]);
    if (seq !== refreshSeq.current) return;

    setWork(w.status === "fulfilled" ? w.value : null);
    setReport(r.status === "fulfilled" ? r.value : null);
    setReportUnavailable(r.status === "rejected");
    setIssues(iss.status === "fulfilled" ? iss.value : []);
    setIssuesUnavailable(iss.status === "rejected");
    setChapters(chs.status === "fulfilled" ? chs.value : []);
    setCharacters(chars.status === "fulfilled" ? chars.value : []);

    const firstFailure = [w, r, iss, chs, chars].find(
      (x): x is PromiseRejectedResult => x.status === "rejected",
    );
    setLoadError(
      firstFailure
        ? formatApiError(firstFailure.reason, { fallback: "报告数据加载失败" })
        : null,
    );
    setLoading(false);
  };

  useEffect(() => {
    if (!workId) {
      setLoading(false);
      return;
    }
    void refresh(workId);
  }, [workId]);

  const runFull = async () => {
    if (!workId) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    setRunningTaskId(null);
    try {
      const r = await apiAnalyze.runAnalyzeFull(workId);
      let failure: string | null = null;
      let hint: string | null = null;

      if (r.cachedReportId) {
        // 5 分钟防抖：后端没起新任务，下面刷出来的必然是上一次的报告
        hint = "5 分钟内刚生成过报告，下面展示的是上一次的结果，稍后可再试。";
      } else if (r.parentTaskId) {
        // skipped 且没有 cachedReportId = 上一次体检还在跑，等它就行
        if (r.skipped) setNotice("上一次体检仍在进行中，正在等它跑完…");
        setRunningTaskId(r.parentTaskId);
        const outcome = await waitForTask(
          r.parentTaskId,
          analyzeDeadlineSeconds(chapters.length),
        );
        if (outcome === "failed") {
          failure = "体检未能完成，请稍后重试。";
        } else if (outcome === "cancelled") {
          hint = "本次体检已取消。";
        } else if (outcome === "timeout") {
          hint = "体检仍在后台进行，跑完后刷新本页即可看到新报告。";
        }
      }

      // refresh 会清空提示，所以收尾文案放在它后面
      await refresh(workId);
      setError(failure);
      setNotice(hint);
    } catch (e) {
      setError(formatApiError(e, { fallback: "体检没能启动，请稍后重试。" }));
    } finally {
      setRunning(false);
      setRunningTaskId(null);
    }
  };

  const cancelRun = async () => {
    if (!runningTaskId || cancelling) return;
    setCancelling(true);
    try {
      // 后端会级联取消子任务，省下几十次 LLM 调用与配额
      await apiAiTasks.cancel(runningTaskId);
      setNotice("已请求取消，正在等后台停下来…");
    } catch (e) {
      setError(formatApiError(e, { fallback: "取消失败，请稍后重试。" }));
    } finally {
      setCancelling(false);
    }
  };

  if (!workId) {
    return (
      <div className="flex-1 grid place-items-center p-8">
        <div className="max-w-sm text-center">
          <h2 className="text-[18px] font-semibold mb-2">需要先选择一部作品</h2>
          <p className="text-[13px] text-text-mute mb-5 leading-relaxed">
            体检报告按作品维度生成。请从「我的小说」选择作品后再进入分析页。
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

  // 报告是生成那一刻的快照；之后写的新章不在里面，但页面照样把它当"当前结论"展示
  // 不只是"新增了章"：删章、重写、换稿（演示作品重建就是这样）同样让结论过期，
  // 而那时报告还会引用已经不存在的第 15-26 章。章数变了或总字数偏离 15% 以上就提示。
  const currentWords = chapters.reduce((n, c) => n + (c.wordCount ?? 0), 0);
  const staleness = (() => {
    if (!report) return null;
    const dCh = chapters.length - report.basisChapters;
    const wordDrift =
      report.basisWords > 0
        ? Math.abs(currentWords - report.basisWords) / report.basisWords
        : currentWords > 0
          ? 1
          : 0;
    if (dCh > 0)
      return `这份报告生成后又新增了 ${dCh} 章，下面的分数与问题都还没算上它们。`;
    if (dCh < 0)
      return `这份报告基于 ${report.basisChapters} 章，现在只剩 ${chapters.length} 章——其中提到的部分章节可能已不存在。`;
    if (wordDrift > 0.15)
      return `报告生成后正文改动较大（${report.basisWords.toLocaleString()} → ${currentWords.toLocaleString()} 字），结论可能已过期。`;
    return null;
  })();

  return (
    <div className="flex-1 flex flex-col min-h-0 gap-2 p-2">
      {/* /analyze 不在 SubNav 的 4 个 tab 里，但没有它就只能绕 TopBar 回构思页 */}
      <SubNavHint>体检结论来自 AI 全书扫描，仅供参考</SubNavHint>
      <ScrollArea className="flex-1 min-h-0">
      <div className="grid grid-cols-12 gap-2">
        {/* 标题卡 */}
        <header className="col-span-12 bg-panel rounded-xl shadow-sm px-5 py-4 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <IconChart width={16} height={16} className="text-brand" />
              <h1 className="text-[16px] font-semibold">小说体检报告</h1>
              {work && (
                <span className="px-1.5 py-0.5 text-[10px] bg-brand-soft text-brand rounded">
                  {work.title}
                </span>
              )}
            </div>
            <p className="text-[12px] text-text-mute mt-1">
              {report
                ? `基于 ${report.basisChapters} 章 / ${report.basisWords.toLocaleString()} 字 · 生成于 ${new Date(report.generatedAt).toLocaleString()}`
                : "尚未生成报告"}
            </p>
          </div>
          <div className="flex items-center gap-3">
            {report && (
              <ScoreCircle
                score={report.payload.overallScore}
                provisional={report.basisWords < PROVISIONAL_WORDS}
              />
            )}
            <button
              onClick={runFull}
              disabled={running}
              className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-strong text-white text-[12.5px] font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {running ? (
                <span className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full border-2 border-white border-t-transparent animate-spin" />
                  体检中…（{analyzeEtaText(chapters.length)}）
                </span>
              ) : report ? (
                "重新生成"
              ) : (
                "立即生成"
              )}
            </button>
            {running && runningTaskId && (
              <button
                onClick={cancelRun}
                disabled={cancelling}
                className="h-9 px-3 rounded-lg border border-border text-[12.5px] text-text-soft hover:text-danger hover:border-danger disabled:opacity-50"
              >
                {cancelling ? "取消中…" : "取消"}
              </button>
            )}
          </div>
        </header>

        {staleness && (
          <div className="col-span-12 bg-warn/10 border border-warn/30 rounded-xl px-5 py-3 flex items-center gap-3">
            <span className="flex-1 text-[12.5px] text-text-soft">
              {staleness}
            </span>
            <button
              onClick={runFull}
              disabled={running}
              className="shrink-0 h-7 px-3 rounded-md bg-panel border border-warn/40 text-[12px] text-warn-strong hover:bg-warn/10 disabled:opacity-50"
            >
              重新体检
            </button>
          </div>
        )}

        {error && (
          <div className="col-span-12 bg-danger/5 border border-danger/30 rounded-xl px-5 py-3 text-[12.5px] text-danger">
            {error}
          </div>
        )}

        {loadError && (
          <div className="col-span-12 bg-danger/5 border border-danger/30 rounded-xl px-5 py-3 flex items-center gap-3">
            <span className="flex-1 text-[12.5px] text-danger">
              {loadError}　下面展示的内容可能不完整。
            </span>
            <button
              onClick={() => void refresh(workId)}
              disabled={loading}
              className="shrink-0 h-7 px-3 rounded-md bg-panel border border-danger/30 text-[12px] text-danger hover:bg-danger/10 disabled:opacity-50"
            >
              重试
            </button>
          </div>
        )}

        {notice && (
          <div className="col-span-12 bg-warn/10 border border-warn/30 rounded-xl px-5 py-3 text-[12.5px] text-text-soft">
            {notice}
          </div>
        )}

        {loading && !report && (
          <div className="col-span-12 bg-panel rounded-xl p-12 text-center text-text-mute animate-pulse">
            正在读取最新报告…
          </div>
        )}

        {!loading && !report && reportUnavailable && (
          <div className="col-span-12 bg-panel rounded-xl p-12 text-center">
            <p className="text-[14px] text-text-soft">读不到体检报告。</p>
            <p className="text-[12px] text-text-mute mt-2">
              这本书可能已经有报告了，只是这次没取回来。先点上方「重试」，别急着重新生成——那会白花一次 AI 额度。
            </p>
          </div>
        )}

        {!loading && !report && !reportUnavailable && (
          <div className="col-span-12 bg-panel rounded-xl p-12 text-center">
            <p className="text-[14px] font-medium text-text">这本书还没有体检报告</p>
            <p className="text-[12px] text-text-mute mt-2">
              让 AI 全书扫描并产出节奏曲线、冲突密度、人物活跃度与一致性建议。
            </p>
            <button
              onClick={runFull}
              disabled={running}
              className="mt-5 inline-flex items-center gap-2 h-9 px-5 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {running ? "体检中…" : "立即生成体检报告"}
            </button>
          </div>
        )}

        {report && (
          <>
            {/* 节奏曲线 */}
            <Card title="节奏曲线" desc="爽点与压抑点的交替分布" colSpan={8}>
              <RhythmChart pacing={report.payload.pacing} />
              <div className="mt-3 flex flex-wrap gap-3 text-[11px] text-text-soft">
                {PACING_LABELS.map((l) => (
                  <Tag key={l} color={PACING_COLOR[l]}>
                    {l}
                  </Tag>
                ))}
              </div>
            </Card>

            {/*
              副标题以前写"对比同类长篇基准"——第二次体检起 baseline 就是用户
              自己上一次的数值，产品里从来没有过行业基准。
            */}
            <Card
              title="核心指标"
              desc="与上一次体检的同项数值对照（首次体检用默认基准）"
              colSpan={4}
            >
              <div className="space-y-2">
                {report.payload.metrics.length === 0 && (
                  <div className="text-[12px] text-text-mute py-4 text-center">
                    本次报告未包含核心指标
                  </div>
                )}
                {report.payload.metrics.map((m) => (
                  <Metric key={m.name} m={m} />
                ))}
              </div>
            </Card>

            {/* 冲突密度热力（C8.1；数据 = chapter_check 的 conflictScore） */}
            <Card
              title="冲突密度热力"
              desc="每格一章，颜色越深冲突越强（未体检的章节为空格）"
              colSpan={6}
            >
              <ConflictHeatmap chapters={chapters} workId={workId} />
            </Card>

            {/* 爽点分布散点（C8.1；数据 = chapter_check 的 excitementCount，单位是"次"） */}
            <Card
              title="爽点分布"
              desc="横轴章节 · 纵轴本章爽点次数"
              colSpan={6}
            >
              <ExcitementScatter chapters={chapters} workId={workId} />
            </Card>

            {/* 角色活跃度 */}
            <Card title="角色活跃度" desc="全书出场次数占比" colSpan={5}>
              <CharacterBars
                data={report.payload.characterActivity}
                characters={characters}
              />
            </Card>

            {/*
              计数用实时列表现算，不用报告快照里的 issuesSummary：
              标一条 ✓ 之后列表少一条而副标题纹丝不动，同一张卡上两个打架的数字。
            */}
            <Card
              title="AI 体检建议"
              desc={
                issuesUnavailable
                  ? "问题列表未能加载"
                  : `未解决问题：高 ${countLevel(issues, "high")} · 中 ${countLevel(issues, "mid")} · 低 ${countLevel(issues, "low")}` +
                    (issueGroups.length < issues.length ? `（归并为 ${issueGroups.length} 项）` : "")
              }
              colSpan={7}
              icon={<IconLightning width={14} height={14} className="text-brand" />}
            >
              {issuesUnavailable ? (
                <div className="py-8 text-center text-danger text-[12.5px]">
                  问题列表没能加载出来，这不代表没有问题。
                </div>
              ) : issues.length === 0 ? (
                <div className="py-8 text-center text-text-mute text-[12.5px]">
                  暂无未解决问题。
                </div>
              ) : (
                <>
                  {missingGoalCount > 0 && (
                    <div className="mb-2 px-3 py-2 rounded-lg bg-bg text-[11.5px] text-text-soft leading-relaxed">
                      还有 {missingGoalCount} 章没填「本章目标」。这不算问题，
                      但填了之后体检才能判断这一章有没有写到位。
                      <Link
                        href={`/outline?work=${workId}`}
                        className="ml-1 text-brand hover:underline"
                      >
                        去大纲补 →
                      </Link>
                    </div>
                  )}
                  <ul className="space-y-2">
                    {issueGroups.slice(0, issueLimit).map((g) => (
                      <Issue
                        key={g.key}
                        group={g}
                        workId={workId}
                        chapters={chapters}
                        onResolved={(ids) =>
                          setIssues((rows) =>
                            rows.filter((r) => !ids.includes(r.id)),
                          )
                        }
                      />
                    ))}
                  </ul>
                  {issueGroups.length > issueLimit && (
                    <button
                      onClick={() => setIssueLimit((n) => n + 20)}
                      className="mt-2 w-full py-2 rounded-lg border border-border text-[12px] text-text-soft hover:text-brand hover:border-brand"
                    >
                      还有 {issueGroups.length - issueLimit} 条 · 展开
                    </button>
                  )}
                  {issues.length >= ISSUE_HARD_CAP && (
                    <p className="mt-2 text-[11px] text-text-mute text-center">
                      接口单次最多返回 {ISSUE_HARD_CAP} 条，处理掉一批后再回来看剩下的。
                    </p>
                  )}
                </>
              )}
            </Card>
          </>
        )}
      </div>
      </ScrollArea>
    </div>
  );
}

function Card({
  title,
  desc,
  colSpan,
  icon,
  children,
}: {
  title: string;
  desc?: string;
  colSpan: number;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section
      className="bg-panel rounded-xl shadow-sm p-4"
      style={{ gridColumn: `span ${colSpan} / span ${colSpan}` }}
    >
      <div className="flex items-start justify-between mb-3">
        <div>
          <div className="flex items-center gap-1.5">
            {icon}
            <h3 className="text-[13.5px] font-semibold">{title}</h3>
          </div>
          {desc && <p className="text-[11.5px] text-text-mute mt-0.5">{desc}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function Tag({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1">
      <span className="w-2 h-2 rounded-full" style={{ background: color }} />
      {children}
    </span>
  );
}

/**
 * 篇幅太短时分数没有参考意义：一章 400 字的新书能拿 95 分，
 * 只是因为还没什么可挑的。灰掉并说明，别让作者误以为写得很好。
 */
const PROVISIONAL_WORDS = 3000;

function ScoreCircle({ score, provisional }: { score: number; provisional?: boolean }) {
  const r = 24;
  const c = 2 * Math.PI * r;
  const off = c * (1 - Math.max(0, Math.min(100, score)) / 100);
  return (
    <div className="flex items-center gap-3">
      <div className="text-right">
        <div className="text-[11px] text-text-mute">综合健康度</div>
        {provisional && (
          <div className="text-[10.5px] text-text-mute mt-0.5">篇幅太短，仅供参考</div>
        )}
      </div>
      <div className="relative w-14 h-14">
        <svg width="56" height="56" className="-rotate-90">
          <circle cx={28} cy={28} r={r} stroke="#ececf2" strokeWidth={4} fill="none" />
          <circle
            cx={28}
            cy={28}
            r={r}
            stroke={provisional ? "#c4c4d0" : "var(--color-brand)"}
            strokeWidth={4}
            fill="none"
            strokeDasharray={c}
            strokeDashoffset={off}
            strokeLinecap="round"
          />
        </svg>
        <div className="absolute inset-0 grid place-items-center text-[14px] font-semibold">
          {Math.round(score)}
        </div>
      </div>
    </div>
  );
}

/**
 * 每条 metric 的满量程。四条 metric 量纲不同（冲突密度 0-10、节奏均衡 0-100），
 * 以前共用 `max(current, baseline)` 归一化——只要 current ≥ baseline 条就恒为 100%，
 * "好指标一律满格"，条长不传达任何信息。
 */
function metricScale(m: AnalysisMetric): number {
  switch (m.unit) {
    case "ratio":
      return 1;
    case "percent":
      return 100;
    case "count_per_chapter":
      return Math.max(5, Math.ceil(Math.max(m.current ?? 0, m.baseline)));
    default:
      return m.name === "冲突密度" ? 10 : 100;
  }
}

function Metric({ m }: { m: AnalysisMetric }) {
  const unit =
    m.unit === "ratio" || m.unit === "percent"
      ? "%"
      : m.unit === "count_per_chapter"
        ? " 次/章"
        : "";

  // 这次没测到就老实说没测。以前这里会落到硬编码的 60 / 80，
  // 长得和实测值一模一样，用户会照着它去改根本没问题的稿子。
  if (m.current == null) {
    return (
      <div>
        <div className="flex items-center justify-between mb-1 text-[12px]">
          <span className="text-text-soft">{m.name}</span>
          <span className="font-semibold text-text-mute">—</span>
        </div>
        <div className="h-1.5 bg-bg rounded-full" />
        <div className="text-[10.5px] text-text-mute mt-0.5">
          本次未检测{m.unmeasuredReason ? ` · ${m.unmeasuredReason}` : ""}
        </div>
      </div>
    );
  }

  const scale = metricScale(m);
  const fmt = (n: number) =>
    m.unit === "ratio" ? Math.round(n * 100) : Math.round(n * 100) / 100;
  const display = fmt(m.current);
  const baseDisplay = fmt(m.baseline);
  // 三态：以用户看到的数字为准判断，避免"显示一样却说优于"
  const trend =
    display === baseDisplay ? "same" : display > baseDisplay ? "up" : "down";
  // 方向：null = 该指标没有"好方向"（如对话占比），只报变化不判好坏；
  //       undefined = M4 早期老报告，按"越高越好"兼容。
  const dir = m.higherIsBetter === undefined ? true : m.higherIsBetter;
  const isGood =
    dir === null ? null : dir ? trend === "up" : trend === "down";
  const barColor =
    trend === "same" || isGood === null
      ? "bg-text-mute"
      : isGood
        ? "bg-success"
        : "bg-warn";
  const baselineLabel =
    m.baselineSource === "initial_default" ? "默认基准" : "上次";
  const pct = (n: number) => Math.max(0, Math.min(100, (n / scale) * 100));
  // score 类不写量纲的话，"冲突密度 5.3"看不出满分是 10 还是 100
  const scaleSuffix = m.unit === "score" ? ` / ${scale}` : "";

  return (
    <div>
      <div className="flex items-center justify-between mb-1 text-[12px]">
        <span className="text-text-soft">{m.name}</span>
        <span className="font-semibold text-text">
          {display}
          {unit}
          <span className="text-text-mute font-normal">{scaleSuffix}</span>
        </span>
      </div>
      <div className="h-1.5 bg-bg rounded-full overflow-hidden relative">
        <div
          className={`h-full rounded-full ${barColor}`}
          style={{ width: `${pct(m.current)}%` }}
        />
        <div
          className="absolute top-0 bottom-0 w-px bg-text-mute"
          style={{ left: `${pct(m.baseline)}%` }}
        />
      </div>
      <div className="text-[10.5px] text-text-mute mt-0.5">
        {baselineLabel} {baseDisplay}
        {unit} ·{" "}
        {trend === "same"
          ? "持平"
          : trend === "up"
            ? isGood === null
              ? "较上次升高"
              : isGood
                ? "高于基准"
                : "高于基准（偏高）"
            : isGood === null
              ? "较上次降低"
              : isGood
                ? "低于基准"
                : "低于基准"}
      </div>
    </div>
  );
}

interface PacingPoint {
  chapter: number;
  label: string;
  score: number;
}

function RhythmChart({
  pacing,
}: {
  pacing: { points: PacingPoint[]; lows: { startChapter: number; endChapter: number; suggestion: string }[] };
}) {
  const W = 700;
  const H = 120;
  const data = pacing.points;

  if (data.length === 0) {
    return (
      <div className="py-8 text-center text-text-mute text-[12px]">
        暂无节奏数据
      </div>
    );
  }

  const pad = 24;
  const stepX =
    data.length > 1 ? (W - pad * 2) / (data.length - 1) : (W - pad * 2) / 2;
  const points = data.map((d, i) => [
    pad + i * stepX,
    H - pad - (Math.max(0, Math.min(100, d.score)) / 100) * (H - pad * 2),
  ] as const);
  const path = points
    .map(([x, y], i) => (i === 0 ? `M${x},${y}` : `L${x},${y}`))
    .join(" ");

  // 章号 → 折线上的 x。章号不连续时按最接近的点取，取不到就丢掉这一段。
  const xOfChapter = (chapter: number): number | null => {
    const exact = data.findIndex((d) => d.chapter === chapter);
    if (exact >= 0) return pad + exact * stepX;
    const after = data.findIndex((d) => d.chapter > chapter);
    if (after > 0) return pad + after * stepX;
    if (after === 0) return pad;
    return null;
  };
  const lows = pacing.lows
    .map((low) => {
      const x1 = xOfChapter(low.startChapter);
      const x2 = xOfChapter(low.endChapter);
      return x1 == null ? null : { ...low, x1, x2: x2 ?? x1 };
    })
    .filter((l): l is NonNullable<typeof l> => l !== null);

  return (
    <div>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <defs>
          <linearGradient id="rhythmGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-brand)" stopOpacity="0.3" />
            <stop offset="100%" stopColor="var(--color-brand)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((p) => (
          <line
            key={p}
            x1={pad}
            x2={W - pad}
            y1={pad + (H - pad * 2) * p}
            y2={pad + (H - pad * 2) * p}
            stroke="#ececf2"
            strokeDasharray="3 3"
          />
        ))}
        <path
          d={`${path} L${W - pad},${H - pad} L${pad},${H - pad} Z`}
          fill="url(#rhythmGrad)"
        />
        <path d={path} stroke="var(--color-brand)" strokeWidth={1.8} fill="none" />
        {points.map(([x, y], i) => (
          <circle
            key={i}
            cx={x}
            cy={y}
            r={data[i].score > 75 ? 4 : 2.5}
            fill={PACING_COLOR[data[i].label] ?? PACING_FALLBACK}
            stroke="white"
            strokeWidth={1.5}
          >
            <title>{`第${data[i].chapter}章 · ${data[i].label} · ${Math.round(data[i].score)}`}</title>
          </circle>
        ))}
        {/*
          低谷区间：x 以前用「章号差」当「索引差」算，删过章或 points 不是每章一条时
          竖线会画错位置；而且只画第 [0] 段，其余低谷静默丢弃。
        */}
        {lows.map((low, i) => (
          <g key={`${low.startChapter}-${i}`}>
            <rect
              x={low.x1}
              width={Math.max(2, low.x2 - low.x1)}
              y={pad}
              height={H - pad * 2}
              fill="#f5a623"
              opacity={0.08}
            />
            <line
              x1={low.x1}
              x2={low.x1}
              y1={pad}
              y2={H - pad}
              stroke="#f5a623"
              strokeDasharray="2 3"
            />
            {i === 0 && (
              <text x={low.x1 + 4} y={pad + 12} fontSize={10} fill="#f5a623">
                ⚠ 第{low.startChapter}章节奏低谷
              </text>
            )}
            <title>{low.suggestion}</title>
          </g>
        ))}
      </svg>
      {lows.length > 1 && (
        <p className="text-[10.5px] text-text-mute mt-1">
          共 {lows.length} 段节奏低谷（图上黄色区间）
        </p>
      )}
      <div className="flex justify-between text-[10px] text-text-mute px-6 mt-1">
        <span>{data[0]?.chapter ?? 1}</span>
        <span>{data[Math.floor(data.length / 2)]?.chapter ?? "—"}</span>
        <span>{data[data.length - 1]?.chapter ?? 1}章</span>
      </div>
    </div>
  );
}

function CharacterBars({
  data,
  characters,
}: {
  data: AnalysisReportDTO["payload"]["characterActivity"];
  characters: CharacterSummary[];
}) {
  if (data.length === 0) {
    return (
      <div className="py-8 text-center text-text-mute text-[12px]">
        暂无角色活跃度数据
      </div>
    );
  }
  const palette = ["#6c5ce7", "#ef4444", "#ec4899", "#3b82f6", "#10b981", "#f59e0b"];
  const nameById = new Map(characters.map((c) => [c.id, c.name] as const));
  // 报告快照里的顺序是 groupBy 的数据库返回顺序，不排序的话"前 6 名"只是任意 6 个
  const top = [...data].sort((a, b) => b.share - a.share).slice(0, 6);
  // share 是 0-1 比例
  return (
    <div className="space-y-2">
      {top.map((d, i) => {
        const pct = Math.round(d.share * 100);
        const color = palette[i % palette.length];
        // 现名优先（角色可能改过名），其次报告生成时的名字快照
        const name = nameById.get(d.characterId) ?? d.name ?? "已删除的角色";
        return (
          <div key={d.characterId} className="flex items-center gap-2 text-[12px]">
            <span
              className="w-20 text-text-soft truncate"
              title={
                d.appearances != null
                  ? `${name} · 全书出场 ${d.appearances} 次`
                  : name
              }
            >
              {name}
            </span>
            <div className="flex-1 h-3.5 bg-bg rounded-full overflow-hidden">
              <div
                className="h-full rounded-full flex items-center justify-end pr-1.5 text-[10px] text-white font-medium"
                style={{ width: `${Math.max(2, pct)}%`, background: color }}
              >
                {pct >= 8 ? `${pct}%` : ""}
              </div>
            </div>
            <span className="w-10 text-right text-text-mute text-[11px]">
              {pct < 8 ? `${pct}%` : ""}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** C8.1 冲突密度热力：每格一章，按 conflictScore 分 4 档着色（0-10） */
function ConflictHeatmap({
  chapters,
  workId,
}: {
  chapters: ChapterSummary[];
  workId: string;
}) {
  const router = useRouter();
  const sorted = [...chapters].sort((a, b) => a.order - b.order);
  if (sorted.length === 0) {
    return <div className="py-6 text-center text-[12px] text-text-mute">暂无章节</div>;
  }
  const colorOf = (score: number | null | undefined): string => {
    if (score == null) return "bg-bg";
    if (score >= 8) return "bg-[#b91c1c]";
    if (score >= 6) return "bg-[#ef4444]";
    if (score >= 4) return "bg-[#fca5a5]";
    return "bg-[#fee2e2]";
  };
  return (
    <div>
      <div className="grid grid-cols-12 gap-1.5">
        {sorted.map((c) => (
          <button
            key={c.id}
            title={`${chapterLabel(c.number, c.title)} · 冲突 ${c.conflictScore ?? "未体检"}`}
            aria-label={`${chapterLabel(c.number, c.title)}，冲突强度 ${c.conflictScore ?? "未体检"}，打开这一章`}
            onClick={() => router.push(`/write?work=${workId}&chapter=${c.id}`)}
            className={`aspect-square rounded ${colorOf(c.conflictScore)} border border-border-soft hover:ring-2 hover:ring-brand transition-shadow`}
          />
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2 text-[10.5px] text-text-mute">
        弱
        <span className="w-3 h-3 rounded bg-[#fee2e2] border border-border-soft" />
        <span className="w-3 h-3 rounded bg-[#fca5a5]" />
        <span className="w-3 h-3 rounded bg-[#ef4444]" />
        <span className="w-3 h-3 rounded bg-[#b91c1c]" />
        强
        <span className="ml-2">灰格 = 未体检</span>
      </div>
    </div>
  );
}

/**
 * C8.1 爽点分布散点：x = 章节序，y = `Chapter.excitementCount`（爽点**次数**，0-20）。
 *
 * y 轴按实际最大值撑开、不做钳制：早先写死除以 10，次数 >10 的章节——恰恰是高潮章——
 * 圆心被算到 viewBox 外面，直接被 SVG 裁掉看不见。
 */
function ExcitementScatter({
  chapters,
  workId,
}: {
  chapters: ChapterSummary[];
  workId: string;
}) {
  const router = useRouter();
  const sorted = [...chapters]
    .sort((a, b) => a.order - b.order)
    .filter((c) => c.excitementCount != null);
  if (sorted.length === 0) {
    return (
      <div className="py-6 text-center text-[12px] text-text-mute">
        暂无爽点数据（运行本章体检后生成）
      </div>
    );
  }
  const W = 400;
  const H = 140;
  const PAD = 22;
  const peak = Math.max(...sorted.map((c) => c.excitementCount ?? 0));
  // 至少画到 10，再按 10 的整数倍往上取，中间那道刻度才不会出现小数
  const yMax = Math.max(10, Math.ceil(peak / 10) * 10);
  const ticks = [0, yMax / 2, yMax];
  const n = Math.max(1, sorted.length - 1);
  const x = (i: number) => PAD + (i / n) * (W - PAD * 2);
  const y = (s: number) => H - PAD - (s / yMax) * (H - PAD * 2);
  const tickIdx = Array.from(
    new Set([0, Math.floor((sorted.length - 1) / 2), sorted.length - 1]),
  );
  const xTicks = tickIdx.map((i) => ({
    i,
    label: `第${sorted[i].number}章`,
  }));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
      {/* 网格 */}
      {ticks.map((s) => (
        <g key={s}>
          <line
            x1={PAD}
            x2={W - PAD}
            y1={y(s)}
            y2={y(s)}
            stroke="#ececf2"
            strokeDasharray="3 3"
          />
          <text x={4} y={y(s) + 3} fontSize={9} fill="#8b8b99">
            {s}
          </text>
        </g>
      ))}
      {/* x 轴刻度：副标题说"横轴章节"，不标章号就没法把点对回具体某一章 */}
      {xTicks.map((t) => (
        <text
          key={t.i}
          x={x(t.i)}
          y={H - PAD + 12}
          fontSize={9}
          fill="#8b8b99"
          textAnchor="middle"
        >
          {t.label}
        </text>
      ))}
      {sorted.map((c, i) => (
        <circle
          key={c.id}
          cx={x(i)}
          cy={y(c.excitementCount ?? 0)}
          r={5}
          fill="#ec4899"
          opacity={0.75}
          className="cursor-pointer hover:opacity-100"
          onClick={() => router.push(`/write?work=${workId}&chapter=${c.id}`)}
        >
          <title>{`${chapterLabel(c.number, c.title)} · 爽点 ${c.excitementCount} 次`}</title>
        </circle>
      ))}
    </svg>
  );
}

/**
 * 问题条目：点击展开 detail/fix 全文；章节 chip 跳写作页；✓ 标已解决。
 *
 * 收的是**一组**同标题问题而不是一条。同一个毛病在十几章各报一次时，
 * 逐条列出来会把真正独特的问题挤到看不见的地方（实测 66 条里 15 条标题完全重复）。
 * 归成一行 + 章节 chip 展开，✓ 一次清掉整组。
 */
function Issue({
  group,
  workId,
  chapters,
  onResolved,
}: {
  group: IssueGroup;
  workId: string;
  chapters: ChapterSummary[];
  onResolved: (ids: string[]) => void;
}) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const issue = group.head;
  const lv = ISSUE_LEVEL_LABEL[issue.level] ?? ISSUE_LEVEL_LABEL.low;

  // 整组涉及的章节合并去重：一条"节奏偏慢"横跨 5 章时，5 个 chip 一起列出来
  const refs = Array.from(new Set(group.items.flatMap((i) => i.chapterRefs)))
    .map((id) => chapters.find((c) => c.id === id))
    .filter((c): c is ChapterSummary => Boolean(c))
    .sort((a, b) => a.number - b.number);

  const resolve = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setResolving(true);
    setResolveError(null);
    try {
      const ids = group.items.map((i) => i.id);
      await Promise.all(
        ids.map((id) => apiIssues.update(id, { resolved: true })),
      );
      onResolved(ids);
    } catch (err) {
      // 空 catch 只把按钮恢复可点，用户会以为是自己没点中，然后反复点
      setResolveError(formatApiError(err, { fallback: "标记失败，请重试" }));
      setResolving(false);
    }
  };

  return (
    <li
      onClick={() => setExpanded((v) => !v)}
      className="flex gap-3 p-3 rounded-lg border border-border hover:border-brand hover:bg-brand-soft/20 transition-colors group cursor-pointer"
    >
      <span
        className={`shrink-0 px-1.5 py-0.5 h-5 rounded text-[10px] font-medium grid place-items-center ${lv.color}`}
      >
        {lv.label}
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] font-medium text-text truncate flex-1">
            {group.merged ? group.merged.title : issue.title}
          </span>
          {!group.merged && group.items.length > 1 && (
            <span
              title={`同类问题在 ${group.items.length} 处出现`}
              className="shrink-0 px-1.5 py-0.5 rounded bg-bg text-text-mute text-[10.5px]"
            >
              ×{group.items.length}
            </span>
          )}
          <button
            onClick={resolve}
            disabled={resolving}
            title={
              group.items.length > 1
                ? `标记这 ${group.items.length} 处为已解决`
                : "标记为已解决"
            }
            className="shrink-0 w-5 h-5 grid place-items-center rounded text-text-mute opacity-0 group-hover:opacity-100 hover:bg-success/15 hover:text-success transition-all disabled:opacity-50"
          >
            ✓
          </button>
        </div>
        {refs.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            {refs.map((c) => (
              <button
                key={c.id}
                onClick={(e) => {
                  e.stopPropagation();
                  router.push(`/write?work=${workId}&chapter=${c.id}`);
                }}
                className="flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-bg text-text-soft hover:bg-brand-soft hover:text-brand transition-colors"
              >
                <IconBookmark width={10} height={10} />
                {chapterLabel(c.number, c.title, { maxTitle: 8 })}
              </button>
            ))}
          </div>
        )}
        {group.merged ? (
          expanded ? (
            <ul className="mt-1.5 space-y-1.5">
              {[...group.items]
                .map((it) => ({ it, ch: chapters.find((c) => c.id === (it.chapterRefs[0] ?? it.scopeId)) }))
                .sort((a, b) => (a.ch?.number ?? 0) - (b.ch?.number ?? 0))
                .map(({ it, ch }) => (
                  <li key={it.id} className="text-[11.5px] leading-relaxed">
                    <span className="text-text-mute">{ch ? `第${ch.number}章` : "某章"}：</span>
                    <span className="text-text">{it.title}</span>
                    {it.detail && <span className="block text-text-soft">{it.detail}</span>}
                  </li>
                ))}
            </ul>
          ) : (
            <p className="text-[11.5px] text-text-soft mt-1 line-clamp-2">
              例：{issue.title}。点开看每章的具体情况。
            </p>
          )
        ) : issue.detail && (
          <p
            className={`text-[11.5px] text-text-soft mt-1 leading-relaxed ${
              expanded ? "" : "line-clamp-2"
            }`}
          >
            {issue.detail}
          </p>
        )}
        {/* 之前 fix 被塞在 detail 的 <p> 里：detail 为 null 时会渲染一个空段落 */}
        {expanded && !group.merged && issue.fix && (
          <p className="text-[11.5px] text-brand mt-1 leading-relaxed">
            建议：{issue.fix}
          </p>
        )}
        {resolveError && (
          <p className="text-[11px] text-danger mt-1">{resolveError}</p>
        )}
      </div>
    </li>
  );
}
