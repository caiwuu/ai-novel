"use client";

import Link from "next/link";
import { useState } from "react";
import { ARC_STAGES, type CharacterSummary } from "@ai-novel/shared";
import { apiCharacters } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";

/**
 * 角色成长弧线：阶段 / 完成度 / 当前情绪 / 最近变化。
 *
 * 来源有两种：
 *   - AI：每次全文体检时，角色一致性检查顺带给出（截至该角色最近一次出场的章）
 *   - 手动：作者在这里改过就锁定，AI 不再覆盖，直到点「交还 AI 跟踪」
 */
export function CharacterArcCard({
  c,
  workId,
  onSaved,
}: {
  c: CharacterSummary;
  workId: string;
  onSaved: (c: CharacterSummary) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [stage, setStage] = useState(c.arcStage);
  const [progress, setProgress] = useState(c.arcProgress);
  const [emotion, setEmotion] = useState(c.currentEmotion ?? "");
  const [change, setChange] = useState(c.recentChange ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const manual = !!c.arcEditedAt;
  const tracked = manual || c.arcAsOfChapter != null;
  const stageIdx = Math.min(Math.max(c.arcStage, 0), ARC_STAGES.length - 1);

  const startEdit = () => {
    setStage(c.arcStage);
    setProgress(c.arcProgress);
    setEmotion(c.currentEmotion ?? "");
    setChange(c.recentChange ?? "");
    setError(null);
    setEditing(true);
  };

  const save = async (body: Parameters<typeof apiCharacters.update>[1]) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await apiCharacters.update(c.id, body));
      setEditing(false);
    } catch (e) {
      setError(formatApiError(e, { fallback: "保存失败" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-bg/30 p-3 col-span-2">
      <div className="flex items-center gap-2 mb-2">
        <div className="text-[11px] text-text-mute">弧线进度</div>
        {tracked && (
          <span
            className={
              "text-[10.5px] px-1.5 py-0.5 rounded " +
              (manual ? "bg-warn/10 text-warn-strong" : "bg-brand-soft text-brand")
            }
            title={manual ? "你手动设定过，AI 体检不会覆盖" : "由全文体检自动跟踪"}
          >
            {manual ? "手动" : "AI 跟踪"}
            {!manual && c.arcAsOfChapter != null && ` · 截至第 ${c.arcAsOfChapter} 章`}
          </span>
        )}
        <div className="flex-1" />
        {!editing && manual && (
          <button
            onClick={() => void save({ arcTrackedByAi: true })}
            disabled={busy}
            className="text-[11.5px] text-text-mute hover:text-brand disabled:opacity-50"
            title="下次全文体检时由 AI 重新判断"
          >
            交还 AI 跟踪
          </button>
        )}
        {!editing && (
          <button
            onClick={startEdit}
            className="text-[11.5px] text-text-mute hover:text-text"
          >
            {tracked ? "修改" : "手动设定"}
          </button>
        )}
      </div>

      {!editing && !tracked && (
        <div className="text-[12px] text-text-mute leading-relaxed">
          还没有追踪数据。运行一次{" "}
          <Link href={`/analyze?work=${workId}`} className="text-brand hover:underline">
            全文体检
          </Link>
          ，AI 会根据各章摘要判断他走到了弧线的哪一步；也可以手动设定。
        </div>
      )}

      {!editing && tracked && (
        <div className="space-y-2.5">
          {/* 阶段 stepper */}
          <div className="flex items-center gap-1">
            {ARC_STAGES.map((label, i) => (
              <div key={label} className="flex-1 flex flex-col items-center gap-1">
                <div
                  className={
                    "h-1.5 w-full rounded-full " + (i <= stageIdx ? "bg-brand" : "bg-border")
                  }
                />
                <span
                  className={
                    "text-[10.5px] " + (i === stageIdx ? "text-brand font-medium" : "text-text-mute")
                  }
                >
                  {label}
                </span>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 text-[12px]">
            <span className="text-text-mute w-14 shrink-0">完成度</span>
            <div className="flex-1 h-1.5 rounded-full bg-border overflow-hidden">
              <div className="h-full bg-brand" style={{ width: `${c.arcProgress}%` }} />
            </div>
            <span className="text-text tabular-nums w-9 text-right">{c.arcProgress}%</span>
          </div>
          <div className="flex gap-2 text-[12px]">
            <span className="text-text-mute w-14 shrink-0">当前情绪</span>
            <span className="text-text">{c.currentEmotion || "—"}</span>
          </div>
          <div className="flex gap-2 text-[12px]">
            <span className="text-text-mute w-14 shrink-0">最近变化</span>
            <span className="text-text leading-relaxed">{c.recentChange || "—"}</span>
          </div>
        </div>
      )}

      {editing && (
        <div className="space-y-2.5">
          <div className="flex gap-1">
            {ARC_STAGES.map((label, i) => (
              <button
                key={label}
                onClick={() => setStage(i)}
                className={
                  "flex-1 h-7 rounded-md text-[11.5px] border " +
                  (stage === i
                    ? "bg-brand-soft text-brand border-brand/40"
                    : "bg-panel text-text-soft border-border-soft hover:text-text")
                }
              >
                {label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-[12px]">
            <span className="text-text-mute w-14 shrink-0">完成度</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={progress}
              onChange={(e) => setProgress(Number(e.target.value))}
              className="flex-1 accent-[var(--color-brand)]"
            />
            <span className="tabular-nums w-9 text-right">{progress}%</span>
          </label>
          <label className="flex items-center gap-2 text-[12px]">
            <span className="text-text-mute w-14 shrink-0">当前情绪</span>
            <input
              value={emotion}
              maxLength={12}
              onChange={(e) => setEmotion(e.target.value)}
              placeholder="如：强压怒意"
              className="flex-1 h-7 px-2 rounded-md border border-border bg-panel outline-none focus:border-brand"
            />
          </label>
          <label className="flex items-start gap-2 text-[12px]">
            <span className="text-text-mute w-14 shrink-0 pt-1.5">最近变化</span>
            <textarea
              value={change}
              maxLength={200}
              rows={2}
              onChange={(e) => setChange(e.target.value)}
              placeholder="最近一次出场里，他身上发生了什么对弧线有意义的变化"
              className="flex-1 px-2 py-1 rounded-md border border-border bg-panel outline-none focus:border-brand resize-none"
            />
          </label>
          <div className="flex items-center gap-2">
            <span className="flex-1 text-[11px] text-text-mute">
              保存后锁定为手动，AI 体检不再覆盖。
            </span>
            <button
              onClick={() => setEditing(false)}
              disabled={busy}
              className="px-3 h-7 rounded-md border border-border text-[12px] text-text-soft disabled:opacity-50"
            >
              取消
            </button>
            <button
              onClick={() =>
                void save({
                  arcStage: stage,
                  arcProgress: progress,
                  currentEmotion: emotion.trim() || null,
                  recentChange: change.trim() || null,
                })
              }
              disabled={busy}
              className="px-3 h-7 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong disabled:opacity-50"
            >
              {busy ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      )}
      {error && <div className="mt-2 text-[12px] text-danger">{error}</div>}
    </div>
  );
}
