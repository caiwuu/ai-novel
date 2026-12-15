"use client";

import { useEffect, useMemo, useState } from "react";
import { IconChartBar } from "@/components/icons";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  apiWorkStats,
  type WorkStatsAiBreakdown,
  type WorkStatsByWorkItem,
  type WorkStatsHeatmap,
  type WorkStatsOverview,
  type WorkStatsTimeseries,
  type WorkStatsTimeseriesPoint,
} from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { formatCost, formatWords, progressPercent } from "@/lib/format";

type Range = 7 | 30 | 90;
type Metric = "words" | "minutes" | "aiCalls" | "cost";

/** 热力图后端按周取窗口，和顶部「近 N 天」不是同一个刻度，标题要写实际值。 */
const HEATMAP_WEEKS: Record<Range, number> = { 7: 4, 30: 8, 90: 12 };

/**
 * 后端 timeseries 支持四种 metric，之前页面写死 words，
 * 「创作时长 / AI 调用 / AI 成本」三条曲线没有任何入口。
 */
const METRICS: Array<{ id: Metric; label: string; title: string }> = [
  { id: "words", label: "字数", title: "日更曲线" },
  { id: "minutes", label: "时长", title: "创作时长" },
  { id: "aiCalls", label: "AI 次数", title: "AI 调用" },
  { id: "cost", label: "AI 成本", title: "AI 成本" },
];

/** 每个 metric 的单位不同，图上的 Max 标签与 tooltip 都得跟着变。 */
function formatMetric(metric: Metric, v: number): string {
  if (metric === "cost") return formatCost(v);
  if (metric === "minutes") return v >= 60 ? `${(v / 60).toFixed(1)} 小时` : `${v} 分钟`;
  if (metric === "aiCalls") return `${v} 次`;
  return `${v.toLocaleString()} 字`;
}

const CATEGORY_META: Record<
  string,
  { label: string; color: string; ringClass: string }
> = {
  paragraph_gen: {
    label: "续写",
    color: "#8b87c7",
    ringClass: "bg-brand",
  },
  paragraph_rewrite: {
    label: "改写",
    color: "#f59e0b",
    ringClass: "bg-orange-400",
  },
  polish: {
    label: "润色",
    color: "#3b82f6",
    ringClass: "bg-blue-400",
  },
  inspire: {
    label: "灵感",
    color: "#fbbf24",
    ringClass: "bg-amber-400",
  },
  chapter_analysis: {
    label: "章节分析",
    color: "#10b981",
    ringClass: "bg-emerald-400",
  },
  work_analysis: {
    label: "全文分析",
    color: "#f43f5e",
    ringClass: "bg-rose-500",
  },
  consistency: {
    label: "一致性",
    color: "#94a3b8",
    ringClass: "bg-slate-400",
  },
  onboarding: {
    label: "创建引导",
    color: "#a855f7",
    ringClass: "bg-purple-500",
  },
  tools: {
    label: "创作工具",
    color: "#14b8a6",
    ringClass: "bg-teal-400",
  },
};

function categoryColor(cat: string): string {
  return CATEGORY_META[cat]?.color ?? "#9ca3af";
}
function categoryLabel(cat: string): string {
  return CATEGORY_META[cat]?.label ?? cat;
}

export default function StatsPage() {
  const [range, setRange] = useState<Range>(30);
  const [metric, setMetric] = useState<Metric>("words");
  const [overview, setOverview] = useState<WorkStatsOverview | null>(null);
  const [series, setSeries] = useState<WorkStatsTimeseries | null>(null);
  const [heatmap, setHeatmap] = useState<WorkStatsHeatmap | null>(null);
  const [byWork, setByWork] = useState<WorkStatsByWorkItem[] | null>(null);
  const [aiBreakdown, setAiBreakdown] = useState<WorkStatsAiBreakdown | null>(
    null,
  );
  // 两个 effect 各管各的错误，否则后成功的那个会把另一个的失败提示清掉，
  // 用户就只剩下一排「—」而不知道为什么
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const error = overviewError ?? rangeError;

  const heatmapWeeks = HEATMAP_WEEKS[range];

  // 顶部 overview 与 byWork 跟时间范围无关，挂载时跑一次
  useEffect(() => {
    let alive = true;
    void Promise.all([apiWorkStats.overview(), apiWorkStats.byWork()])
      .then(([o, b]) => {
        if (!alive) return;
        setOverview(o);
        setByWork(b);
        setOverviewError(null);
      })
      .catch((e) => {
        if (alive)
          setOverviewError(formatApiError(e, { fallback: "总览数据加载失败" }));
      });
    return () => {
      alive = false;
    };
  }, []);

  // timeseries / heatmap / aiBreakdown 跟随 range
  // 切 range 时先清空，避免"标题写近 90 天、图里画的还是近 7 天"这种错配
  useEffect(() => {
    let alive = true;
    const since = new Date(Date.now() - range * 24 * 3600_000).toISOString();
    setSeries(null);
    setHeatmap(null);
    setAiBreakdown(null);
    void Promise.all([
      apiWorkStats.timeseries({ metric, period: "day", since }),
      apiWorkStats.heatmap(HEATMAP_WEEKS[range]),
      apiWorkStats.aiBreakdown({ since }),
    ])
      .then(([s, h, b]) => {
        if (!alive) return;
        setSeries(s);
        setHeatmap(h);
        setAiBreakdown(b);
        setRangeError(null);
      })
      .catch((e) => {
        if (alive)
          setRangeError(formatApiError(e, { fallback: "图表数据加载失败" }));
      });
    return () => {
      alive = false;
    };
  }, [range, metric]);

  const aiRatioWarn = useMemo(() => {
    if (!aiBreakdown || aiBreakdown.totalCount === 0) return null;
    const aiOnlyCats = ["paragraph_gen", "paragraph_rewrite", "polish"];
    const heavy = aiBreakdown.byCategory
      .filter((c) => aiOnlyCats.includes(c.category))
      .reduce((s, c) => s + c.count, 0);
    const ratio = heavy / aiBreakdown.totalCount;
    return ratio > 0.6 ? Math.round(ratio * 100) : null;
  }, [aiBreakdown]);

  return (
    <div className="flex flex-col gap-4 min-h-0">
      <header className="flex items-center gap-3">
        <div className="w-10 h-10 grid place-items-center rounded-lg bg-bg text-text-soft">
          <IconChartBar width={20} height={20} />
        </div>
        <div className="flex-1">
          <h1 className="text-[18px] font-semibold text-text">作品数据</h1>
          <p className="text-[12.5px] text-text-mute">
            所有作品的总体写作统计 — 日更曲线、活跃时段、AI 使用占比、字数对比。
          </p>
        </div>
        {/* 时间范围 */}
        <div className="inline-flex rounded-lg bg-bg p-0.5">
          {([7, 30, 90] as Range[]).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`px-3 h-7 rounded-md text-[12px] transition-colors ${
                range === r
                  ? "bg-panel shadow-sm text-text"
                  : "text-text-soft hover:text-text"
              }`}
            >
              近 {r} 天
            </button>
          ))}
        </div>
      </header>

      {error && (
        <div className="px-4 py-2 rounded-lg bg-danger/10 text-[12.5px] text-danger">
          {error}
        </div>
      )}

      {aiRatioWarn != null && (
        <div className="px-4 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[12.5px] text-amber-800">
          ⚠ 近 {range} 天有 {aiRatioWarn}% 的 AI 调用用于续写 / 改写 / 润色（按调用次数，不是正文字数占比）。
        </div>
      )}

      {/* 顶部 5 数字 */}
      <div className="grid grid-cols-5 gap-3">
        <StatCard label="累计字数" value={overview ? formatWords(overview.totalWords) : "—"} />
        <StatCard label="累计章节" value={overview?.totalChapters ?? "—"} />
        <StatCard label="创作天数" value={overview?.totalDays ?? "—"} />
        <StatCard label="累计 AI 任务" value={overview?.totalAiCalls ?? "—"} />
        <StatCard
          label="累计 AI 成本"
          value={overview ? formatCost(overview.totalCostMicroUsd) : "—"}
          accent
        />
      </div>

      {/* 第 1 排：日更曲线 + 活跃时段热力 */}
      <div className="grid grid-cols-2 gap-4">
        <Card
          title={`${METRICS.find((m) => m.id === metric)!.title} · 近 ${range} 天`}
          action={
            <div className="inline-flex rounded-md bg-bg p-0.5">
              {METRICS.map((m) => (
                <button
                  key={m.id}
                  onClick={() => setMetric(m.id)}
                  className={`px-2 h-6 rounded text-[11px] transition-colors ${
                    metric === m.id
                      ? "bg-panel shadow-sm text-text"
                      : "text-text-soft hover:text-text"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          }
        >
          {series ? (
            series.points.length > 0 ? (
              <DailyLineChart
                points={series.points}
                range={range}
                metric={metric}
              />
            ) : (
              <ChartEmpty>{`这段时间没有记录`}</ChartEmpty>
            )
          ) : (
            <ChartLoading />
          )}
        </Card>
        <Card
          title={`活跃时段分布 · 近 ${heatmapWeeks} 周`}
          desc={
            heatmap?.approximation === "usage-hourly"
              ? "按真实写作时段统计"
              : "按每章「最后一次保存」落在哪个时段统计，不等于实际写作时长"
          }
        >
          {heatmap ? (
            heatmap.cells.some((c) => c.sessions > 0) ? (
              <HourHeatmap cells={heatmap.cells} />
            ) : (
              <ChartEmpty>{`近 ${heatmapWeeks} 周没有编辑记录`}</ChartEmpty>
            )
          ) : (
            <ChartLoading />
          )}
        </Card>
      </div>

      {/* 第 2 排：作品对比 + AI 占比 */}
      <div className="grid grid-cols-2 gap-4">
        <Card title="作品对比">
          {byWork ? (
            byWork.length > 0 ? (
              <WorkCompareTable rows={byWork} />
            ) : (
              <ChartEmpty>{`还没有作品`}</ChartEmpty>
            )
          ) : (
            <ChartLoading />
          )}
        </Card>
        <Card title={`AI 调用占比 · 近 ${range} 天`}>
          {aiBreakdown ? (
            aiBreakdown.totalCount > 0 ? (
              <AiBreakdownChart data={aiBreakdown} />
            ) : (
              <ChartEmpty>{`这段时间没有 AI 任务`}</ChartEmpty>
            )
          ) : (
            <ChartLoading />
          )}
        </Card>
      </div>
    </div>
  );
}

// ============== 子组件 ==============

function Card({
  title,
  desc,
  action,
  children,
}: {
  title: string;
  desc?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-panel rounded-xl shadow-sm p-4">
      <div className="mb-3 flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium text-text">{title}</div>
          {desc && (
            <div className="text-[11px] text-text-mute mt-0.5">{desc}</div>
          )}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

function StatCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: number | string;
  accent?: boolean;
}) {
  return (
    <div className="bg-panel rounded-xl shadow-sm p-4">
      <div className="text-[11.5px] text-text-mute">{label}</div>
      <div
        className={`mt-1.5 text-[20px] font-semibold tracking-tight ${
          accent ? "text-brand" : "text-text"
        }`}
      >
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
    </div>
  );
}

function ChartLoading() {
  return (
    <div className="h-[180px] grid place-items-center text-[12.5px] text-text-mute">
      加载中…
    </div>
  );
}

function ChartEmpty({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-[180px] grid place-items-center text-[12.5px] text-text-mute">
      {children}
    </div>
  );
}

// ----- 日更曲线 -----
function DailyLineChart({
  points,
  range,
  metric,
}: {
  points: WorkStatsTimeseriesPoint[];
  range: Range;
  metric: Metric;
}) {
  // 按日期填补，缺的日子 = 0
  const days = useMemo(() => {
    const today = new Date();
    const list: { bucket: string; value: number }[] = [];
    const map = new Map(points.map((p) => [p.bucket, p.value]));
    for (let i = range - 1; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 24 * 3600_000);
      const bucket = new Date(d.getTime() + 8 * 3600_000)
        .toISOString()
        .slice(0, 10);
      list.push({ bucket, value: map.get(bucket) ?? 0 });
    }
    return list;
  }, [points, range]);

  const max = Math.max(1, ...days.map((d) => d.value));
  const W = 520;
  const H = 180;
  const PAD_X = 24;
  const PAD_Y = 24;
  const innerW = W - PAD_X * 2;
  const innerH = H - PAD_Y * 2;
  const stepX = days.length > 1 ? innerW / (days.length - 1) : innerW;

  const path = days
    .map((d, i) => {
      const x = PAD_X + i * stepX;
      const y = PAD_Y + innerH - (d.value / max) * innerH;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
  const area = `${path} L${(PAD_X + (days.length - 1) * stepX).toFixed(1)} ${PAD_Y + innerH} L${PAD_X} ${PAD_Y + innerH} Z`;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[180px]">
      {/* 网格线 */}
      {[0.25, 0.5, 0.75, 1].map((t) => (
        <line
          key={t}
          x1={PAD_X}
          x2={W - PAD_X}
          y1={PAD_Y + innerH * (1 - t)}
          y2={PAD_Y + innerH * (1 - t)}
          stroke="#e5e7eb"
          strokeDasharray="3 3"
        />
      ))}
      <path d={area} fill="rgba(139, 135, 199, 0.12)" />
      <path d={path} fill="none" stroke="#8b87c7" strokeWidth={2} />
      {days.map((d, i) => {
        const isToday = i === days.length - 1;
        // 0 值的历史日子不画点（避免底部一排噪点）；今天例外——
        // 它是"进行中的真实 0"，不画会让人以为今天的字数没被统计进来
        if (d.value === 0 && !isToday) return null;
        const x = PAD_X + i * stepX;
        const y = PAD_Y + innerH - (d.value / max) * innerH;
        return (
          <circle
            key={d.bucket}
            cx={x}
            cy={y}
            r={isToday ? 3.5 : 2.5}
            fill={isToday ? "#fff" : "#8b87c7"}
            stroke={isToday ? "#8b87c7" : undefined}
            strokeWidth={isToday ? 2 : undefined}
          >
            <title>
              {isToday
                ? `今天（进行中） ${formatMetric(metric, d.value)}`
                : `${d.bucket} ${formatMetric(metric, d.value)}`}
            </title>
          </circle>
        );
      })}
      {/* 标签：起 / 中 / 末 */}
      {[0, Math.floor(days.length / 2), days.length - 1].map((i) => (
        <text
          key={i}
          x={PAD_X + i * stepX}
          y={H - 4}
          textAnchor={i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"}
          fontSize={10}
          fill="#9ca3af"
        >
          {days[i].bucket.slice(5)}
        </text>
      ))}
      <text x={PAD_X} y={PAD_Y - 6} fontSize={10} fill="#9ca3af">
        Max {formatMetric(metric, max)}
      </text>
    </svg>
  );
}

// ----- 24×7 热力 -----
/**
 * 只画 `sessions`（该时段有几章的最后一次编辑），不画 `words`。
 *
 * 后端的 words 是"把整章当前总字数一次性记到最后一次保存的那个小时"——
 * 一章写了两周、周三 15:00 存了最后一次，热力图就会宣称周三 15:00 写了 3,110 字。
 * sessions 则是可以被字面理解的真实计数。
 */
function HourHeatmap({ cells }: { cells: WorkStatsHeatmap["cells"] }) {
  const max = Math.max(1, ...cells.map((c) => c.sessions));
  const grid: number[][] = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => 0),
  );
  for (const c of cells) grid[c.weekday][c.hour] = c.sessions;

  const dayLabels = ["日", "一", "二", "三", "四", "五", "六"];

  return (
    <div className="select-none">
      <div className="flex flex-col gap-[3px]">
        {grid.map((row, w) => (
          <div key={w} className="flex items-center gap-1.5">
            <span className="w-4 text-[10px] text-text-mute">
              {dayLabels[w]}
            </span>
            <div className="flex gap-[2px] flex-1">
              {row.map((v, h) => {
                const ratio = v / max;
                const opacity =
                  v === 0 ? 0.06 : Math.max(0.18, ratio * 0.95);
                return (
                  <div
                    key={h}
                    className="flex-1 aspect-square rounded-sm"
                    style={{
                      backgroundColor: `rgba(139, 135, 199, ${opacity})`,
                    }}
                    title={
                      v === 0
                        ? `周${dayLabels[w]} ${h}:00 — 无编辑记录`
                        : `周${dayLabels[w]} ${h}:00 — ${v} 章的最后一次编辑`
                    }
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {/* 左侧星期标签 w-4 + gap-1.5 = 22px，刻度要跟着缩进才对得上格子 */}
      <div className="mt-2 pl-[22px] flex items-center justify-between text-[10px] text-text-mute">
        <span>0:00</span>
        <span>6:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>23:00</span>
      </div>
    </div>
  );
}

// ----- 作品对比表 -----
function WorkCompareTable({ rows }: { rows: WorkStatsByWorkItem[] }) {
  const maxWords = Math.max(1, ...rows.map((r) => r.totalWords));
  return (
    <ScrollArea className="h-[220px]" viewportClassName="space-y-2.5 pr-1">
      {rows.map((r) => {
        const ratio = r.totalWords / maxWords;
        return (
          <div key={r.workId} className="text-[12.5px]">
            <div className="flex items-center gap-2 mb-1">
              <span
                className="w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: r.coverColor }}
              />
              <div className="flex-1 truncate text-text font-medium">
                {r.title}
              </div>
              <span className="text-text-mute whitespace-nowrap shrink-0 tabular-nums">
                {formatWords(r.totalWords)} / {progressPercent(r.progress)}%
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex-1 h-1.5 rounded-full bg-bg overflow-hidden">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.max(2, ratio * 100)}%`,
                    backgroundColor: r.coverColor,
                  }}
                />
              </div>
              <span className="text-[11px] text-text-mute whitespace-nowrap shrink-0 tabular-nums text-right">
                {r.totalChapters} 章 · {r.aiCalls} AI
              </span>
            </div>
          </div>
        );
      })}
    </ScrollArea>
  );
}

// ----- AI 占比饼图 -----
function AiBreakdownChart({ data }: { data: WorkStatsAiBreakdown }) {
  const items = data.byCategory
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);
  const total = data.totalCount;

  // 简易甜甜圈
  let acc = 0;
  const SIZE = 160;
  const R = 64;
  const STROKE = 28;
  const C = SIZE / 2;
  const circumference = 2 * Math.PI * R;

  return (
    <div className="flex items-center gap-4">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="w-[160px] h-[160px] shrink-0"
      >
        <circle
          cx={C}
          cy={C}
          r={R}
          fill="none"
          stroke="#f3f4f6"
          strokeWidth={STROKE}
        />
        {items.map((c) => {
          const portion = c.count / total;
          const dash = portion * circumference;
          const gap = circumference - dash;
          const offset = -acc * circumference;
          acc += portion;
          return (
            <circle
              key={c.category}
              cx={C}
              cy={C}
              r={R}
              fill="none"
              stroke={categoryColor(c.category)}
              strokeWidth={STROKE}
              strokeDasharray={`${dash} ${gap}`}
              strokeDashoffset={offset}
              transform={`rotate(-90 ${C} ${C})`}
            />
          );
        })}
        <text
          x={C}
          y={C}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={13}
          fill="#374151"
          fontWeight={600}
        >
          {total} 次
        </text>
      </svg>
      <div className="flex-1">
        <ul className="space-y-1.5">
          {items.map((c) => (
            <li
              key={c.category}
              className="flex items-center gap-2 text-[12px] text-text-soft"
            >
              <span
                className="w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: categoryColor(c.category) }}
              />
              <span className="flex-1 truncate">
                {categoryLabel(c.category)}
              </span>
              <span className="text-text-mute">
                {c.count} · {formatCost(c.costMicroUsd)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
