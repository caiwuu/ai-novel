"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { ChapterSummary, VolumeSummary } from "@ai-novel/shared";
import { chapterLabel } from "@/lib/chapter-label";

/**
 * 结构视图：三幕 + 关键节拍 + 张力心电图。
 *
 * 回答的是同一个问题——"这本书的形状对不对"：
 *   - 三幕：按计划总章数 25% / 50% / 25% 切分；恰好三卷时（创建引导按三幕骨架建的就是三卷）
 *     直接用卷作为幕，卷描述就是幕的内容。
 *   - 节拍：激励事件 / 第一转折 / 中点 / 至暗时刻 / 高潮落在第几章，写到没有。
 *   - 心电图：每章体检给出的冲突分（0-10），对照一条"理想张力"参考线；没体检的章留空，
 *     不拿 0 冒充实测值。
 */

type VolumeWithChapters = VolumeSummary & { chapters: ChapterSummary[] };

const BEATS = [
  { key: "inciting", label: "激励事件", at: 0.1, hint: "打破日常、把主角推上路的事件" },
  { key: "plot1", label: "第一转折", at: 0.25, hint: "主角做出无法回头的选择，进入第二幕" },
  { key: "mid", label: "中点", at: 0.5, hint: "局势反转或真相揭开，目标从被动变主动" },
  { key: "dark", label: "至暗时刻", at: 0.75, hint: "一切看似失败，缺陷付出最大代价" },
  { key: "climax", label: "高潮", at: 0.9, hint: "主角用改变后的自己解决核心冲突" },
] as const;

/** 理想张力参考线（0-10）：缓升、中点小峰、至暗前回落、高潮最高、结局回落 */
function idealTension(p: number): number {
  const pts: [number, number][] = [
    [0, 3], [0.1, 5], [0.25, 6], [0.4, 5.5], [0.5, 7], [0.65, 6.5],
    [0.75, 8], [0.82, 6.5], [0.9, 9.5], [1, 4],
  ];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    if (p <= x1) return y0 + ((y1 - y0) * (p - x0)) / (x1 - x0 || 1);
  }
  return 4;
}

export function StructureView({
  volumes,
  workId,
}: {
  volumes: VolumeWithChapters[];
  workId: string;
}) {
  const ordered = useMemo(
    () => [...volumes].sort((a, b) => a.order - b.order).flatMap((v) => v.chapters),
    [volumes],
  );
  const planned = Math.max(
    volumes.reduce((n, v) => n + (v.targetChapters ?? v.chapters.length), 0),
    ordered.length,
    1,
  );
  const volumeActs = volumes.length === 3;

  // 幕边界（以"第几个位置"计，1-based，含端点）
  const acts = useMemo(() => {
    if (volumeActs) {
      let start = 1;
      return [...volumes]
        .sort((a, b) => a.order - b.order)
        .map((v, i) => {
          const len = Math.max(v.targetChapters ?? 0, v.chapters.length, 1);
          const act = {
            name: ["第一幕 · 建置", "第二幕 · 对抗", "第三幕 · 结局"][i],
            title: v.title,
            desc: v.description,
            from: start,
            to: start + len - 1,
          };
          start += len;
          return act;
        });
    }
    const a1 = Math.max(1, Math.round(planned * 0.25));
    const a2 = Math.max(a1 + 1, Math.round(planned * 0.75));
    return [
      { name: "第一幕 · 建置", title: null, desc: null, from: 1, to: a1 },
      { name: "第二幕 · 对抗", title: null, desc: null, from: a1 + 1, to: a2 },
      { name: "第三幕 · 结局", title: null, desc: null, from: a2 + 1, to: planned },
    ];
  }, [volumeActs, volumes, planned]);
  const total = Math.max(acts[acts.length - 1]?.to ?? planned, 1);

  const beats = BEATS.map((b) => {
    const pos = Math.max(1, Math.round(total * b.at));
    const ch = ordered[pos - 1] ?? null;
    return { ...b, pos, ch };
  });

  const scored = ordered.filter((c) => c.conflictScore != null).length;
  const [hover, setHover] = useState<number | null>(null);

  // ---- 心电图几何 ----
  const W = 1200;
  const H = 220;
  const padL = 28;
  const padB = 22;
  const x = (pos: number) => padL + ((pos - 0.5) / total) * (W - padL - 8);
  const y = (v: number) => 8 + (1 - v / 10) * (H - padB - 8);
  const idealPath = Array.from({ length: 61 }, (_, i) => {
    const p = i / 60;
    return `${i === 0 ? "M" : "L"}${(padL + p * (W - padL - 8)).toFixed(1)},${y(idealTension(p)).toFixed(1)}`;
  }).join(" ");
  // 实测折线：遇到没体检的章就断开，不连成假趋势
  const segments: string[] = [];
  let cur = "";
  ordered.forEach((c, i) => {
    if (c.conflictScore == null) {
      if (cur) segments.push(cur);
      cur = "";
      return;
    }
    cur += `${cur ? "L" : "M"}${x(i + 1).toFixed(1)},${y(c.conflictScore).toFixed(1)} `;
  });
  if (cur) segments.push(cur);

  const hovered = hover != null ? ordered[hover - 1] : null;

  return (
    <div className="space-y-2">
      {/* 三幕条 */}
      <section className="bg-panel rounded-xl shadow-sm p-5">
        <div className="flex items-baseline gap-2 mb-3">
          <h2 className="text-[14px] font-semibold">三幕结构</h2>
          <span className="text-[11.5px] text-text-mute">
            {volumeActs
              ? "本书恰好三卷，按卷划分三幕"
              : `按计划 ${total} 章的 25% / 50% / 25% 划分；改卷的目标章数会改变边界`}
          </span>
        </div>
        <div className="relative">
          <div className="flex h-9 rounded-lg overflow-hidden text-[11.5px]">
            {acts.map((a, i) => (
              <div
                key={a.name}
                className={`flex items-center justify-center border-r last:border-r-0 border-panel ${
                  ["bg-brand/15 text-brand", "bg-warn/15 text-warn-strong", "bg-success/15 text-success"][i]
                }`}
                style={{ width: `${((a.to - a.from + 1) / total) * 100}%` }}
                title={`第 ${a.from}-${a.to} 章`}
              >
                <span className="truncate px-2">
                  {a.name} · 第{a.from}-{a.to}章
                </span>
              </div>
            ))}
          </div>
          {/* 写到哪了 */}
          {ordered.length > 0 && (
            <div
              className="absolute -top-1 -bottom-1 w-0.5 bg-text rounded"
              style={{ left: `${(Math.min(ordered.length, total) / total) * 100}%` }}
              title={`已写到第 ${ordered.length} 章`}
            />
          )}
        </div>
        <div className="grid grid-cols-3 gap-2 mt-3">
          {acts.map((a) => {
            const inAct = ordered.slice(a.from - 1, a.to);
            const done = inAct.filter((c) => c.status === "done").length;
            return (
              <div key={a.name} className="rounded-lg bg-bg/50 p-3">
                <div className="text-[12px] font-medium text-text">
                  {a.title ?? a.name}
                </div>
                <div className="text-[11px] text-text-mute mt-0.5">
                  已写 {inAct.length} / {a.to - a.from + 1} 章 · 完成 {done}
                </div>
                {a.desc ? (
                  <p className="text-[11.5px] text-text-soft mt-1.5 leading-relaxed line-clamp-4">{a.desc}</p>
                ) : (
                  <p className="text-[11px] text-text-mute mt-1.5">
                    {volumeActs ? "这一卷还没有写描述，可在卷标题旁的编辑里补上。" : ""}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 节拍 */}
      <section className="bg-panel rounded-xl shadow-sm p-5">
        <h2 className="text-[14px] font-semibold mb-3">关键节拍</h2>
        <div className="grid grid-cols-5 gap-2">
          {beats.map((b) => (
            <div key={b.key} className="rounded-lg border border-border-soft p-3" title={b.hint}>
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${b.ch ? (b.ch.status === "done" ? "bg-success" : "bg-brand") : "bg-border"}`}
                />
                <span className="text-[12px] font-medium">{b.label}</span>
              </div>
              <div className="text-[11px] text-text-mute mt-1">约第 {b.pos} 章</div>
              {b.ch ? (
                <Link
                  href={`/write?work=${workId}&chapter=${b.ch.id}`}
                  className="block text-[11.5px] text-text-soft hover:text-brand mt-1 truncate"
                >
                  {chapterLabel(b.ch.number, b.ch.title)}
                </Link>
              ) : (
                <div className="text-[11px] text-text-mute mt-1">尚未写到</div>
              )}
              <div className="text-[10.5px] text-text-mute mt-1 leading-snug">{b.hint}</div>
            </div>
          ))}
        </div>
      </section>

      {/* 心电图 */}
      <section className="bg-panel rounded-xl shadow-sm p-5">
        <div className="flex items-baseline gap-2 mb-2">
          <h2 className="text-[14px] font-semibold">张力心电图</h2>
          <span className="text-[11.5px] text-text-mute">
            实线 = 每章体检的冲突分；虚线 = 理想张力参考。已体检 {scored} / {ordered.length} 章
          </span>
        </div>
        {scored === 0 ? (
          <div className="text-[12px] text-text-mute py-6 text-center">
            还没有章节体检数据。去{" "}
            <Link href={`/analyze?work=${workId}`} className="text-brand hover:underline">
              分析页
            </Link>{" "}
            跑一次全文体检，或在写作页右栏对单章体检。
          </div>
        ) : (
          <div className="relative">
            <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" onMouseLeave={() => setHover(null)}>
              {/* 幕分隔 */}
              {acts.slice(1).map((a) => (
                <line
                  key={a.name}
                  x1={x(a.from) - (x(2) - x(1)) / 2}
                  x2={x(a.from) - (x(2) - x(1)) / 2}
                  y1={4}
                  y2={H - padB}
                  stroke="var(--color-border)"
                  strokeDasharray="3 3"
                />
              ))}
              {[0, 5, 10].map((v) => (
                <g key={v}>
                  <line x1={padL} x2={W - 8} y1={y(v)} y2={y(v)} stroke="var(--color-border-soft)" />
                  <text x={padL - 6} y={y(v) + 3} textAnchor="end" fontSize="9" fill="var(--color-text-mute)">
                    {v}
                  </text>
                </g>
              ))}
              <path d={idealPath} fill="none" stroke="var(--color-text-mute)" strokeWidth="1" strokeDasharray="4 3" opacity="0.6" />
              {segments.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="var(--color-danger)" strokeWidth="2" strokeLinejoin="round" />
              ))}
              {ordered.map((c, i) =>
                c.conflictScore != null ? (
                  <circle key={c.id} cx={x(i + 1)} cy={y(c.conflictScore)} r={hover === i + 1 ? 4 : 2.5} fill="var(--color-danger)" />
                ) : null,
              )}
              {/* 透明命中区：整列可悬停 */}
              {ordered.map((c, i) => (
                <rect
                  key={`hit-${c.id}`}
                  x={x(i + 1) - (W - padL) / total / 2}
                  y={0}
                  width={(W - padL) / total}
                  height={H - padB}
                  fill="transparent"
                  onMouseEnter={() => setHover(i + 1)}
                />
              ))}
              {[1, Math.ceil(total / 2), total].map((n) => (
                <text key={n} x={x(n)} y={H - 6} textAnchor="middle" fontSize="9" fill="var(--color-text-mute)">
                  第{n}章
                </text>
              ))}
            </svg>
            {hovered && (
              <div className="mt-1 text-[11.5px] text-text-soft">
                <Link href={`/write?work=${workId}&chapter=${hovered.id}`} className="text-brand hover:underline">
                  {chapterLabel(hovered.number, hovered.title)}
                </Link>
                {" · "}
                {hovered.conflictScore != null ? `冲突 ${hovered.conflictScore} / 10` : "未体检"}
                {hovered.excitementCount != null && ` · 爽点 ${hovered.excitementCount} 次`}
                {` · 参考 ${idealTension((hover! - 0.5) / total).toFixed(1)}`}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
