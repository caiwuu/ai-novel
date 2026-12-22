"use client";

/**
 * 本章场景列表。
 *
 * 场景是小说的最小叙事单位（地点 / 时间 / 视角 任一切换即换场），
 * 由正文里的 `sceneBreak` 节点派生——所以这里是只读结构 + 可编辑元信息：
 * 顺序和正文归正文管，作者填的地点 / 视角 / 目标归这里管。
 *
 * 为什么必须有这块 UI：不然场景层就是"后端有、AI 用上了、但作者看不见"，
 * 没人知道该去正文里插分隔符。
 */

import { useCallback, useEffect, useState } from "react";
import type {
  CharacterSummary,
  SceneSplitProposal,
  SceneSummary,
  SuggestScenesOutput,
} from "@ai-novel/shared";
import { apiAiHistory, apiCharacters, apiChapters, apiScenes } from "@/lib/api";
import { waitForTask } from "@/lib/ai-task-wait";
import { formatApiError } from "@/lib/format-error";
import { Select } from "./ui/select";

/** 前导场（章内第一个分隔符之前）的 id，与后端 leadSceneId() 一致 */
export const leadSceneIdOf = (chapterId: string) => `${chapterId}__lead`;

export const sceneHasInfo = (s: SceneSummary) =>
  Boolean(s.title || s.location || s.storyTime || s.povCharacterId || s.goal || s.outcome);

export function SceneList({
  chapterId,
  workId,
  /** 上下文接口算出来的"光标所在场"，用于高亮 */
  currentSceneId,
  /** 正文变化的信号：+1 时重拉（分隔符增删后列表要跟上） */
  epoch,
  onJumpToScene,
  onApplySceneSplits,
  onDeleteScene,
  onSceneUpdated,
}: {
  chapterId?: string;
  workId?: string;
  currentSceneId?: string | null;
  epoch?: number;
  onJumpToScene?: (sceneId: string) => void;
  onApplySceneSplits?: (
    splits: SceneSplitProposal[],
  ) => Promise<{ inserted: number; missed: number }>;
  /** 请求删除一场（由外层弹确认） */
  onDeleteScene?: (scene: SceneSummary) => void;
  /** 场景信息改过：正文顶部的第 1 场标题要跟着变 */
  onSceneUpdated?: () => void;
}) {
  const [scenes, setScenes] = useState<SceneSummary[] | null>(null);
  const [chars, setChars] = useState<CharacterSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!chapterId) {
      setScenes(null);
      return;
    }
    try {
      setScenes(await apiScenes.listByChapter(chapterId));
      setError(null);
    } catch (e) {
      setError(formatApiError(e, { fallback: "场景列表加载失败" }));
    }
  }, [chapterId]);

  useEffect(() => {
    void load();
  }, [load, epoch]);

  useEffect(() => {
    if (!workId) return;
    let alive = true;
    apiCharacters
      .list(workId)
      .then((r) => alive && setChars(r))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [workId]);

  const patch = async (id: string, body: Parameters<typeof apiScenes.update>[1]) => {
    const updated = await apiScenes.update(id, body);
    setScenes((cur) => cur?.map((s) => (s.id === updated.id ? updated : s)) ?? cur);
    onSceneUpdated?.();
  };

  if (!chapterId) return null;
  if (error) {
    return <div className="text-[11.5px] text-danger">{error}</div>;
  }
  if (!scenes) {
    return <div className="text-[11.5px] text-text-mute">加载中…</div>;
  }

  // 只有一场 = 作者还没分过场。与其显示一个孤零零的条目，不如告诉他这个功能存在。
  const single = scenes.length <= 1;

  return (
    <div className="space-y-1.5">
      {single && (
        <>
          {/*
            以前这里写"本章还没有分场"，下面却列着"第 1 场"，自相矛盾。
            未分场时整章本来就是一场，说清"目前整章算一场"才对得上眼前看到的东西。
          */}
          <div className="text-[11px] text-text-mute leading-relaxed">
            目前整章算作一场。换地点、换时间、换视角时，用工具栏的「◇ 分场」插一个分隔，
            AI 续写就知道自己身处哪一场，不会写着写着跑到别的地方去。
          </div>
          {onApplySceneSplits && (
            <SuggestScenesButton
              chapterId={chapterId}
              onApply={onApplySceneSplits}
              onDone={load}
            />
          )}
        </>
      )}
      <ul className="space-y-1">
        {scenes.map((s, i) => {
          const isCurrent = s.id === currentSceneId;
          const open = openId === s.id;
          const meta = [s.location, s.storyTime, s.povName ? `视角·${s.povName}` : null]
            .filter(Boolean)
            .join(" · ");
          return (
            <li
              key={s.id}
              className={`rounded-md border transition-colors ${
                isCurrent ? "border-brand bg-brand/5" : "border-border-soft"
              }`}
            >
              <div className="flex items-center gap-2 px-2 py-1.5">
                <button
                  type="button"
                  onClick={() => onJumpToScene?.(s.id)}
                  disabled={!onJumpToScene}
                  title={onJumpToScene ? "跳到正文这一场" : undefined}
                  className="flex-1 min-w-0 text-left disabled:cursor-default"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`shrink-0 w-4 h-4 grid place-items-center rounded text-[10px] ${
                        isCurrent
                          ? "bg-brand text-white"
                          : "bg-bg text-text-mute"
                      }`}
                    >
                      {i + 1}
                    </span>
                    <span className="text-[12px] text-text truncate">
                      {s.title || `第 ${i + 1} 场`}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-text-mute">
                      {s.wordCount} 字
                    </span>
                    {/* 分场得分来自单章体检；没体检过就不显示，不用 0 冒充 */}
                    {s.conflictScore != null && (
                      <span
                        className="shrink-0 text-[10.5px] text-orange-500"
                        title="本场冲突强度 0-10（来自单章体检）"
                      >
                        ⚡{s.conflictScore}
                      </span>
                    )}
                    {s.excitementCount != null && s.excitementCount > 0 && (
                      <span
                        className="shrink-0 text-[10.5px] text-amber-500"
                        title="本场爽点次数（来自单章体检）"
                      >
                        ★{s.excitementCount}
                      </span>
                    )}
                  </div>
                  {meta && (
                    <div className="text-[10.5px] text-text-mute truncate mt-0.5 pl-[22px]">
                      {meta}
                    </div>
                  )}
                  {s.goal && (
                    <div className="text-[10.5px] text-text-soft truncate mt-0.5 pl-[22px]">
                      目标：{s.goal}
                    </div>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setOpenId(open ? null : s.id)}
                  title="编辑这一场的地点 / 时间 / 视角 / 目标"
                  className="shrink-0 text-[10.5px] px-1.5 py-0.5 rounded border border-border text-text-mute hover:text-brand hover:border-brand transition-colors"
                >
                  {open ? "收起" : "编辑"}
                </button>
                {/* 第 1 场没有分隔符，什么信息都没填时没有东西可删 */}
                {onDeleteScene && (s.id !== leadSceneIdOf(s.chapterId) || sceneHasInfo(s)) && (
                  <button
                    type="button"
                    onClick={() => onDeleteScene(s)}
                    title="删除这一场（正文保留）"
                    className="shrink-0 -ml-1 text-[10.5px] px-1.5 py-0.5 rounded border border-border text-text-mute hover:text-danger hover:border-danger transition-colors"
                  >
                    删除
                  </button>
                )}
              </div>

              {open && (
                <SceneMetaForm
                  // 信息在别处被清空后表单要跟着换，否则一点保存又写回去
                  key={[s.title, s.location, s.storyTime, s.povCharacterId, s.goal].join("\u0000")}
                  scene={s}
                  characters={chars}
                  onSave={(body) => patch(s.id, body)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * AI 建议分场。
 *
 * 两段式：先出候选让作者过目，确认后才动正文。
 * 不做"一键自动切"——分场是结构决策，AI 判断错了会把一场戏拦腰砍断，
 * 而作者要撤销得手动删分隔符，比自己插一遍还麻烦。
 */
function SuggestScenesButton({
  chapterId,
  onApply,
  onDone,
}: {
  chapterId: string;
  onApply: (
    splits: SceneSplitProposal[],
  ) => Promise<{ inserted: number; missed: number }>;
  onDone: () => void | Promise<void>;
}) {
  const [running, setRunning] = useState(false);
  const [proposals, setProposals] = useState<SceneSplitProposal[] | null>(null);
  const [applying, setApplying] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const run = async () => {
    setRunning(true);
    setErr(null);
    setResult(null);
    try {
      const { taskId } = await apiChapters.suggestScenes(chapterId);
      const outcome = await waitForTask(taskId, 90);
      if (outcome !== "succeeded") {
        // 失败 / 超时时 output 是 null。读了就会把空数组说成"本章只有一场"
        setErr(
          outcome === "timeout"
            ? "分场分析超时，请稍后重试"
            : outcome === "cancelled"
              ? "已取消"
              : "分场分析失败",
        );
        return;
      }
      const detail = await apiAiHistory.detail(taskId);
      const scenes =
        (detail.output as SuggestScenesOutput | null)?.scenes ?? [];
      if (scenes.length < 2) {
        setResult("AI 认为本章就是一场戏，不需要分场。");
      } else {
        setProposals(scenes);
      }
    } catch (e) {
      setErr(formatApiError(e, { fallback: "分场建议生成失败" }));
    } finally {
      setRunning(false);
    }
  };

  const apply = async () => {
    if (!proposals) return;
    setApplying(true);
    setErr(null);
    try {
      const { inserted, missed } = await onApply(proposals);
      setProposals(null);
      setResult(
        inserted === 0
          ? "未能在正文里定位到建议的分场位置，可在正文光标处点工具栏「◇ 分场」手动插入"
          : missed > 0
            ? `已插入 ${inserted} 个分隔，另有 ${missed} 处未在正文里找到对应位置`
            : `已插入 ${inserted} 个分隔`,
      );
      await onDone();
    } catch (e) {
      setErr(formatApiError(e, { fallback: "应用失败" }));
    } finally {
      setApplying(false);
    }
  };

  if (proposals) {
    return (
      <div className="rounded-md border border-brand/40 bg-brand/5 p-2 space-y-1.5">
        <div className="text-[11px] text-text">
          AI 建议分成 {proposals.length} 场：
        </div>
        <ol className="space-y-1">
          {proposals.map((p, i) => (
            <li key={i} className="text-[11px] leading-relaxed">
              <span className="text-text">
                {i + 1}. {p.title}
              </span>
              {(p.location || p.storyTime) && (
                <span className="text-text-mute">
                  {" "}
                  · {[p.location, p.storyTime].filter(Boolean).join(" · ")}
                </span>
              )}
              <div className="text-[10.5px] text-text-mute truncate pl-3">
                从「{p.anchorText}」开始
              </div>
            </li>
          ))}
        </ol>
        {err && <div className="text-[10.5px] text-danger">{err}</div>}
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => void apply()}
            disabled={applying}
            className="flex-1 h-6 rounded bg-brand text-white text-[11px] hover:bg-brand-strong disabled:opacity-50"
          >
            {applying ? "插入中…" : "插入分隔符"}
          </button>
          <button
            type="button"
            onClick={() => setProposals(null)}
            disabled={applying}
            className="px-2 h-6 rounded border border-border text-[11px] text-text-mute hover:text-text"
          >
            取消
          </button>
        </div>
        <div className="text-[10px] text-text-mute leading-relaxed">
          分隔符会插进正文，位置不对时直接选中删掉即可。
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => void run()}
        disabled={running}
        className="w-full h-6 rounded border border-border text-[11px] text-text-soft hover:text-brand hover:border-brand transition-colors disabled:opacity-50"
      >
        {running ? "分析中…（约 10 秒）" : "让 AI 建议分场"}
      </button>
      {err && <div className="text-[10.5px] text-danger">{err}</div>}
      {result && <div className="text-[10.5px] text-text-mute">{result}</div>}
    </div>
  );
}

function SceneMetaForm({
  scene,
  characters,
  onSave,
}: {
  scene: SceneSummary;
  characters: CharacterSummary[];
  onSave: (body: Parameters<typeof apiScenes.update>[1]) => Promise<void>;
}) {
  const [title, setTitle] = useState(scene.title ?? "");
  const [location, setLocation] = useState(scene.location ?? "");
  const [storyTime, setStoryTime] = useState(scene.storyTime ?? "");
  const [pov, setPov] = useState(scene.povCharacterId ?? "");
  const [goal, setGoal] = useState(scene.goal ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      await onSave({
        title: title.trim() || null,
        location: location.trim() || null,
        storyTime: storyTime.trim() || null,
        povCharacterId: pov || null,
        goal: goal.trim() || null,
      });
    } catch (e) {
      setErr(formatApiError(e, { fallback: "保存失败" }));
    } finally {
      setSaving(false);
    }
  };

  const field =
    "w-full px-2 py-1 rounded border border-border bg-panel text-[11.5px]";

  return (
    <div className="px-2 pb-2 space-y-1.5 border-t border-border-soft pt-2">
      <input
        className={field}
        placeholder="这一场叫什么（如：夜宿破庙）"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="grid grid-cols-2 gap-1.5">
        <input
          className={field}
          placeholder="地点"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
        />
        <input
          className={field}
          placeholder="故事时间（如：次日清晨）"
          value={storyTime}
          onChange={(e) => setStoryTime(e.target.value)}
        />
      </div>
      <Select
        value={pov}
        onChange={setPov}
        size="sm"
        className="w-full"
        options={[
          { value: "", label: "视角人物（未指定）" },
          ...characters.map((c) => ({ value: c.id, label: c.name })),
        ]}
      />
      <input
        className={field}
        placeholder="这一场要达成什么"
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
      />
      {err && <div className="text-[10.5px] text-danger">{err}</div>}
      <button
        type="button"
        onClick={() => void save()}
        disabled={saving}
        className="w-full h-6 rounded bg-brand text-white text-[11px] hover:bg-brand-strong disabled:opacity-50"
      >
        {saving ? "保存中…" : "保存"}
      </button>
      <div className="text-[10px] text-text-mute leading-relaxed">
        这些信息会直接进 AI 续写的上下文——填了地点和目标，AI 就不会跑题。
      </div>
    </div>
  );
}
