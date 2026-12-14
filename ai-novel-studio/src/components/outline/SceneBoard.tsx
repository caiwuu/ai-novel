"use client";

/**
 * 大纲 · 场景视图。
 *
 * 章视图只能看到"第 12 章讲什么"，但改稿的操作单位是场：
 * 「把这一场挪到下一章开头」是长篇最常做的结构调整，在章视图里只能手动剪贴，
 * 剪完伏笔位置、出场记录、体检指标全部错位。
 *
 * 这里按章分组铺场景卡，支持跨章拖拽。落点由后端 `POST /scenes/:id/move` 处理——
 * 它会重写两章的 contentJson（场景边界是正文里的真实节点），并保住场景元信息。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { ChapterSummary, SceneSummary } from "@ai-novel/shared";
import { apiScenes } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { chapterLabel } from "@/lib/chapter-label";

interface DragState {
  sceneId: string;
  fromChapterId: string;
}

export function SceneBoard({
  workId,
  chapters,
  onChanged,
}: {
  workId: string;
  chapters: ChapterSummary[];
  /** 移动会改正文和字数，通知外层重拉章节列表 */
  onChanged?: () => void;
}) {
  const [scenes, setScenes] = useState<SceneSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dropHint, setDropHint] = useState<string | null>(null);
  // 落点平时是隐形的 8px 间隙，只有真的拖起来才显形。
  // 不做这个状态的话，用户看到的就是一排卡片，完全不知道能往哪儿放。
  const [dragging, setDragging] = useState(false);

  const load = useCallback(async () => {
    try {
      setScenes(await apiScenes.listByWork(workId));
      setError(null);
    } catch (e) {
      setError(formatApiError(e, { fallback: "场景加载失败" }));
    }
  }, [workId]);

  useEffect(() => {
    void load();
  }, [load]);

  const byChapter = useMemo(() => {
    const m = new Map<string, SceneSummary[]>();
    for (const s of scenes ?? []) {
      const arr = m.get(s.chapterId) ?? [];
      arr.push(s);
      m.set(s.chapterId, arr);
    }
    return m;
  }, [scenes]);

  const move = async (
    sceneId: string,
    targetChapterId: string,
    targetIndex: number,
  ) => {
    setBusy(true);
    setNotice(null);
    try {
      await apiScenes.move(sceneId, { targetChapterId, targetIndex });
      await load();
      onChanged?.();
      setNotice("已移动。这一场的正文、地点、视角、目标都跟着走了。");
      setTimeout(() => setNotice(null), 4000);
    } catch (e) {
      setError(formatApiError(e, { fallback: "移动失败" }));
    } finally {
      setBusy(false);
      dragRef.current = null;
      setDropHint(null);
      setDragging(false);
    }
  };

  if (error) {
    return (
      <div className="bg-panel rounded-xl shadow-sm p-6 text-center">
        <p className="text-[12.5px] text-danger">{error}</p>
        <button
          onClick={() => void load()}
          className="mt-3 h-8 px-3 rounded-md border border-border text-[12px] text-text-soft hover:text-brand hover:border-brand"
        >
          重试
        </button>
      </div>
    );
  }
  if (!scenes) {
    return (
      <div className="bg-panel rounded-xl shadow-sm p-10 text-center text-[12.5px] text-text-mute">
        正在加载场景…
      </div>
    );
  }

  const totalScenes = scenes.length;
  const splitChapters = [...byChapter.values()].filter((v) => v.length > 1).length;

  return (
    <div className="space-y-3">
      <div className="bg-panel rounded-xl shadow-sm px-4 py-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <p className="text-[12px] text-text-soft">
            共 {totalScenes} 场，其中 {splitChapters} 章做过分场。
            <span className="text-text-mute">
              　拖动卡片可在章与章之间调整结构。
            </span>
          </p>
          {busy && <span className="text-[12px] text-brand">移动中…</span>}
        </div>
        {notice && (
          <p className="mt-1.5 text-[11.5px] text-success">{notice}</p>
        )}
        {splitChapters === 0 && (
          <p className="mt-1.5 text-[11.5px] text-text-mute leading-relaxed">
            还没有章做过分场。在写作页用工具栏的「◇ 分场」把一章切成几场戏
            （换地点、换时间、换视角时切），这里就能按场调整全书结构。
          </p>
        )}
      </div>

      <div className="space-y-2">
        {chapters.map((ch) => {
          const list = byChapter.get(ch.id) ?? [];
          return (
            <div key={ch.id} className="bg-panel rounded-xl shadow-sm p-3">
              <div className="flex items-center justify-between gap-2 mb-2">
                <Link
                  href={`/write?work=${workId}&chapter=${ch.id}`}
                  className="text-[12.5px] font-medium text-text hover:text-brand transition-colors truncate"
                >
                  {chapterLabel(ch.number, ch.title)}
                </Link>
                <span className="shrink-0 text-[11px] text-text-mute">
                  {list.length} 场 · {ch.wordCount} 字
                </span>
              </div>

              {/* items-start：卡片按自身内容高度排，不然内容少的会被拉成一片空白 */}
              <div className="flex gap-1 flex-wrap items-start">
                {list.map((s, i) => (
                  <div key={s.id} className="flex items-stretch">
                    <DropSlot
                      active={dropHint === `${ch.id}:${i}`}
                      dragging={dragging}
                      disabled={busy}
                      onEnter={() => setDropHint(`${ch.id}:${i}`)}
                      onLeave={() => setDropHint(null)}
                      onDrop={() => {
                        const d = dragRef.current;
                        if (d) void move(d.sceneId, ch.id, i);
                      }}
                    />
                    <SceneCard
                      scene={s}
                      index={i}
                      disabled={busy}
                      onDragStart={() => {
                        dragRef.current = {
                          sceneId: s.id,
                          fromChapterId: ch.id,
                        };
                        setDragging(true);
                      }}
                      onDragEnd={() => {
                        setDragging(false);
                        setDropHint(null);
                      }}
                    />
                  </div>
                ))}
                {/* 末位落点：整章为空时它就是唯一落点 */}
                <DropSlot
                  active={dropHint === `${ch.id}:${list.length}`}
                  dragging={dragging}
                  disabled={busy}
                  wide={list.length === 0}
                  onEnter={() => setDropHint(`${ch.id}:${list.length}`)}
                  onLeave={() => setDropHint(null)}
                  onDrop={() => {
                    const d = dragRef.current;
                    if (d) void move(d.sceneId, ch.id, list.length);
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 卡片之间的插入位。
 *
 * 平时是 4px 的透明间隙（不占视觉），一旦开始拖就显形成一条虚线竖条，
 * 光标悬上去变成实心紫条。不这样做的话，用户看到的只是一排卡片，
 * 完全不知道能拖、更不知道能放到哪儿。
 */
function DropSlot({
  active,
  dragging,
  disabled,
  wide,
  onEnter,
  onLeave,
  onDrop,
}: {
  active: boolean;
  dragging: boolean;
  disabled: boolean;
  wide?: boolean;
  onEnter: () => void;
  onLeave: () => void;
  onDrop: () => void;
}) {
  return (
    <div
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault(); // 不 preventDefault 浏览器不会触发 drop
        e.dataTransfer.dropEffect = "move";
        onEnter();
      }}
      onDragLeave={onLeave}
      onDrop={(e) => {
        e.preventDefault();
        if (!disabled) onDrop();
      }}
      className={`self-stretch rounded transition-all ${
        wide
          ? "min-w-[130px] min-h-[56px] border border-dashed border-border-soft"
          : active
            ? "w-5 bg-brand"
            : dragging
              ? "w-4 border-l-2 border-dashed border-brand/40"
              : "w-1"
      } ${active && wide ? "bg-brand/15 border-brand" : ""}`}
      aria-hidden={!wide}
    >
      {wide && (
        <div className="h-full grid place-items-center text-[11px] text-text-mute px-2 text-center">
          {active ? "放这里" : "本章还没有场景"}
        </div>
      )}
    </div>
  );
}

function SceneCard({
  scene,
  index,
  disabled,
  onDragStart,
  onDragEnd,
}: {
  scene: SceneSummary;
  index: number;
  disabled: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const meta = [scene.location, scene.storyTime, scene.povName]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      draggable={!disabled}
      onDragStart={(e) => {
        // 不 setData 的话 Firefox 根本不会启动拖拽（Chrome 能，很容易漏测）
        e.dataTransfer.setData("text/plain", scene.id);
        e.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      title="拖动可调整这一场在全书中的位置"
      className={`group w-[190px] rounded-lg border border-border bg-bg p-2 select-none transition-all ${
        disabled
          ? "opacity-60"
          : "cursor-grab active:cursor-grabbing hover:border-brand hover:shadow-md"
      }`}
    >
      <div className="flex items-center gap-1.5">
        {/* 把手：卡片不带这个就完全读不出"可以拖" */}
        <span
          aria-hidden
          className="shrink-0 text-[11px] leading-none text-text-mute/50 group-hover:text-brand transition-colors"
        >
          ⠿
        </span>
        <span className="shrink-0 w-4 h-4 grid place-items-center rounded bg-panel text-[10px] text-text-mute">
          {index + 1}
        </span>
        <span className="text-[12px] text-text truncate flex-1">
          {scene.title || `第 ${index + 1} 场`}
        </span>
        <span className="shrink-0 text-[10px] text-text-mute">
          {scene.wordCount}
        </span>
      </div>
      {meta && (
        <div className="mt-1 text-[10.5px] text-text-mute truncate">{meta}</div>
      )}
      {scene.goal && (
        <div className="mt-1 text-[10.5px] text-text-soft line-clamp-2 leading-snug">
          {scene.goal}
        </div>
      )}
      {(scene.conflictScore != null ||
        (scene.excitementCount ?? 0) > 0) && (
        <div className="mt-1 flex items-center gap-2 text-[10px]">
          {scene.conflictScore != null && (
            <span className="text-orange-500">⚡{scene.conflictScore}</span>
          )}
          {(scene.excitementCount ?? 0) > 0 && (
            <span className="text-amber-500">★{scene.excitementCount}</span>
          )}
        </div>
      )}
    </div>
  );
}
