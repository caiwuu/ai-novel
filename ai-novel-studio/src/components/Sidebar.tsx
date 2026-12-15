"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  IconPlus,
  IconMore,
  IconChevronDown,
  IconChevronRight,
  IconCheckCircle,
  IconLightning,
  IconTrash,
  IconSort,
} from "./icons";
import { ScrollArea } from "./ui/scroll-area";
import { formatWords, progressPercent } from "@/lib/format";
import { formatApiError } from "@/lib/format-error";

export type ChapterDisplayStatus =
  | "done"
  | "writing"
  | "draft"
  | "warn"
  | "fire";

export interface SidebarChapter {
  id: string;
  title: string;
  status?: ChapterDisplayStatus;
  wordCount?: number;
}

export interface SidebarVolume {
  id: string;
  title: string;
  progress: string;
  /** 悬停说明：progress 的分母在"有无目标章数"两种情况下含义不同 */
  progressHint?: string;
  chapters: SidebarChapter[];
}

interface Props {
  volumes: SidebarVolume[];
  activeChapterId: string;
  totals?: {
    words: number;
    targetWords: number;
    chapters: number;
  };
  onChapterSelect: (id: string) => void;
  onCreateChapter?: (volumeId?: string) => void;
  creatingChapter?: boolean;
  /** 失败时抛出，由本组件的确认弹窗内联展示（弹窗保持打开） */
  onDeleteChapter?: (id: string) => Promise<void> | void;
  onCreateVolume?: () => void;
  onEditVolume?: (volumeId: string) => void;
  onDeleteVolume?: (volumeId: string) => void;
  /** C1.4 章节排序：同卷内上移/下移（resolve 后父级刷新列表） */
  onMoveChapter?: (id: string, direction: "up" | "down") => Promise<void>;
}

const statusIcon: Record<ChapterDisplayStatus, React.ReactNode> = {
  done: <IconCheckCircle width={14} height={14} className="text-success" />,
  warn: <span className="w-2 h-2 rounded-full bg-warn" />,
  fire: <IconLightning width={12} height={12} className="text-danger" />,
  writing: <span className="w-2 h-2 rounded-full bg-brand" />,
  draft: <span className="text-[11px] text-text-mute">草稿</span>,
};

export function Sidebar({
  volumes,
  activeChapterId,
  totals,
  onChapterSelect,
  onCreateChapter,
  creatingChapter,
  onDeleteChapter,
  onCreateVolume,
  onEditVolume,
  onDeleteVolume,
  onMoveChapter,
}: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  /** 选中某个卷时，顶部「新建章节」会直接建在该卷下面（支持空卷直接建章） */
  const [selectedVolumeId, setSelectedVolumeId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // 排序模式：章节项显示 ↑↓，替代状态图标
  const [sortMode, setSortMode] = useState(false);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);

  const move = async (id: string, direction: "up" | "down") => {
    if (!onMoveChapter || movingId) return;
    setMovingId(id);
    setMoveError(null);
    try {
      await onMoveChapter(id, direction);
    } catch (e) {
      // 没有这层 catch 时按钮是 `void move(...)`，失败就只剩一条 unhandled rejection，
      // 用户看到"顺序没变"会一直重复点
      setMoveError(formatApiError(e, { fallback: "移动失败，请重试" }));
    } finally {
      setMovingId(null);
    }
  };

  // 展开活动章所在的卷：新建章节会落到当前卷，⌘K / 大纲跳章也可能落到折叠的卷里，
  // 不展开的话用户会看到"编辑器切走了、左栏却没有高亮项"。
  // 只在活动章真的换了（以及首次拿到卷列表）时动手，否则每次保存刷新 volumes
  // 都会把用户手动折叠的卷强行展开回去。
  const autoExpandedFor = useRef<string | null>(null);
  const expandedOnce = useRef(false);
  useEffect(() => {
    if (volumes.length === 0) return;
    if (expandedOnce.current && autoExpandedFor.current === activeChapterId) {
      return;
    }
    expandedOnce.current = true;
    autoExpandedFor.current = activeChapterId;
    const target =
      volumes.find((v) => v.chapters.some((c) => c.id === activeChapterId)) ??
      volumes[0];
    setExpanded((prev) =>
      prev[target.id] ? prev : { ...prev, [target.id]: true },
    );
  }, [volumes, activeChapterId]);

  // 弹窗的 Esc 关闭（删除进行中不响应，避免关掉正在跑的操作）
  useEffect(() => {
    if (!pendingDelete) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !deleting) setPendingDelete(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingDelete, deleting]);

  const toggle = (id: string) =>
    setExpanded((s) => ({ ...s, [id]: !s[id] }));

  const totalProgress =
    totals && totals.targetWords > 0 ? totals.words / totals.targetWords : 0;
  const percent = progressPercent(totalProgress);

  return (
    <aside className="w-[230px] bg-panel rounded-xl shadow-sm flex flex-col shrink-0 overflow-hidden">
      <div className="p-3 flex items-center gap-2">
        <button
          onClick={() => onCreateChapter?.(selectedVolumeId ?? undefined)}
          disabled={creatingChapter}
          title={
            selectedVolumeId
              ? `将在「${volumes.find((v) => v.id === selectedVolumeId)?.title ?? "当前卷"}」下新建章节`
              : "在当前章节所在卷新建章节"
          }
          className="flex-1 flex items-center justify-center gap-1.5 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13px] font-medium transition-colors disabled:opacity-60"
        >
          <IconPlus width={14} height={14} />
          {creatingChapter ? "创建中…" : "新建章节"}
        </button>
        {onCreateVolume && (
          <button
            onClick={onCreateVolume}
            title="新建卷"
            className="w-9 h-9 grid place-items-center rounded-lg text-text-soft hover:bg-bg"
          >
            <IconPlus width={16} height={16} />
          </button>
        )}
      </div>

      <ScrollArea className="flex-1" viewportClassName="px-2 pb-2">
        {volumes.length === 0 && (
          <div className="px-3 py-6 text-[12px] text-text-mute text-center">
            暂无章节，点击上方"新建章节"开始
          </div>
        )}
        {volumes.map((vol) => {
          const open = expanded[vol.id];
          const isSelectedVol = selectedVolumeId === vol.id;
          const showVolumeMenu = !!(onCreateChapter || onEditVolume || onDeleteVolume);
          return (
            <div key={vol.id} className="mb-1">
              <div
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSelectedVolumeId(vol.id);
                  toggle(vol.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedVolumeId(vol.id);
                    toggle(vol.id);
                  }
                }}
                className={`group w-full flex items-center gap-1 px-2 py-1.5 text-[13px] font-medium rounded-md cursor-pointer transition-colors ${
                  isSelectedVol
                    ? "bg-brand-soft/60 text-brand"
                    : "text-text hover:bg-bg"
                }`}
              >
                {open ? (
                  <IconChevronDown
                    width={14}
                    height={14}
                    className={isSelectedVol ? "text-brand shrink-0" : "text-text-mute shrink-0"}
                  />
                ) : (
                  <IconChevronRight
                    width={14}
                    height={14}
                    className={isSelectedVol ? "text-brand shrink-0" : "text-text-mute shrink-0"}
                  />
                )}
                <span className="flex-1 text-left truncate">{vol.title}</span>
                <span
                  title={vol.progressHint}
                  className={`text-[11px] text-text-mute shrink-0 whitespace-nowrap ${
                    showVolumeMenu ? "group-hover:hidden" : ""
                  }`}
                >
                  ({vol.progress})
                </span>
                {showVolumeMenu && (
                  <VolumeMenuButton
                    onCreateChapter={
                      onCreateChapter
                        ? () => {
                            setSelectedVolumeId(vol.id);
                            setExpanded((s) => ({ ...s, [vol.id]: true }));
                            onCreateChapter(vol.id);
                          }
                        : undefined
                    }
                    onEdit={
                      onEditVolume ? () => onEditVolume(vol.id) : undefined
                    }
                    onDelete={
                      onDeleteVolume
                        ? () => onDeleteVolume(vol.id)
                        : undefined
                    }
                  />
                )}
              </div>
              {open && vol.chapters.length === 0 && onCreateChapter && (
                <button
                  type="button"
                  disabled={creatingChapter}
                  onClick={() => {
                    setSelectedVolumeId(vol.id);
                    onCreateChapter(vol.id);
                  }}
                  className="ml-7 mt-1 mb-1 w-[calc(100%-1.75rem)] flex items-center justify-center gap-1 h-7 rounded-md border border-dashed border-border text-[11.5px] text-text-mute hover:text-brand hover:border-brand/50 hover:bg-brand-soft/30 transition-colors disabled:opacity-50"
                >
                  <IconPlus width={11} height={11} />
                  在此卷新建章节
                </button>
              )}
              {open &&
                vol.chapters.map((ch, ci) => {
                  const active = ch.id === activeChapterId;
                  return (
                    <div
                      key={ch.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setSelectedVolumeId(null);
                        onChapterSelect(ch.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedVolumeId(null);
                          onChapterSelect(ch.id);
                        }
                      }}
                      className={`group w-full flex items-center gap-2 pl-7 pr-1.5 py-1.5 text-[12.5px] rounded-md text-left transition-colors cursor-pointer ${
                        active
                          ? "bg-brand-soft text-brand font-medium"
                          : "text-text-soft hover:bg-bg"
                      }`}
                    >
                      <span className="flex-1 truncate">{ch.title}</span>
                      {sortMode ? (
                        <span className="shrink-0 inline-flex items-center gap-0.5">
                          <button
                            type="button"
                            title={
                              ci === 0
                                ? "已在本卷首位；跨卷调整请到大纲页"
                                : "上移"
                            }
                            disabled={ci === 0 || movingId !== null}
                            onClick={(e) => {
                              e.stopPropagation();
                              void move(ch.id, "up");
                            }}
                            className="w-5 h-5 grid place-items-center rounded text-text-mute hover:text-brand hover:bg-brand-soft disabled:opacity-30"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            title={
                              ci === vol.chapters.length - 1
                                ? "已在本卷末位；跨卷调整请到大纲页"
                                : "下移"
                            }
                            disabled={
                              ci === vol.chapters.length - 1 ||
                              movingId !== null
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              void move(ch.id, "down");
                            }}
                            className="w-5 h-5 grid place-items-center rounded text-text-mute hover:text-brand hover:bg-brand-soft disabled:opacity-30"
                          >
                            ↓
                          </button>
                        </span>
                      ) : (
                        <>
                          <span
                            className={`shrink-0 min-w-5 h-4 inline-flex items-center justify-center whitespace-nowrap ${
                              onDeleteChapter ? "group-hover:hidden" : ""
                            }`}
                          >
                            {ch.status && statusIcon[ch.status]}
                          </span>
                          {onDeleteChapter && (
                            <button
                              type="button"
                              aria-label="删除章节"
                              title="删除章节"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeleteError(null);
                                setPendingDelete({ id: ch.id, title: ch.title });
                              }}
                              className="hidden group-hover:inline-flex shrink-0 w-5 h-5 items-center justify-center rounded text-text-mute hover:text-danger hover:bg-danger/10"
                            >
                              <IconTrash width={12} height={12} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
            </div>
          );
        })}
      </ScrollArea>

      {moveError && (
        <div className="mx-2 mb-2 rounded-md bg-danger/10 px-2.5 py-1.5 text-[11.5px] text-danger">
          {moveError}
        </div>
      )}

      {totals && (
        <div className="border-t border-border px-4 py-3.5 text-[12px] space-y-2.5">
          <div className="font-semibold text-text text-[13px]">全书统计</div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-text-soft">
            <div>
              <div className="text-text-mute text-[10.5px] mb-0.5">
                字数 / 预计
              </div>
              <div className="text-text font-semibold text-[12.5px]">
                {formatWords(totals.words)}
                <span className="text-text-mute font-normal">
                  {" "}
                  / {formatWords(totals.targetWords)}
                </span>
              </div>
            </div>
            <div>
              <div className="text-text-mute text-[10.5px] mb-0.5">章节数</div>
              <div className="text-text font-semibold text-[12.5px]">
                {totals.chapters} 章
              </div>
            </div>
            <div>
              <div className="text-text-mute text-[10.5px] mb-0.5">完成度</div>
              <div className="text-text font-semibold text-[12.5px]">
                {percent}%
              </div>
            </div>
          </div>
          <div className="h-1.5 bg-bg rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-brand to-pink-400 rounded-full"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      )}

      <div className="border-t border-border flex">
        <Link
          href="/trash"
          className="flex-1 flex items-center justify-center gap-1.5 py-2.5 text-[12px] text-text-soft hover:bg-bg"
        >
          <IconTrash width={14} height={14} />
          回收站
        </Link>
        <div className="w-px bg-border" />
        <button
          onClick={() => setSortMode((v) => !v)}
          disabled={!onMoveChapter}
          title={
            onMoveChapter
              ? "进入/退出排序模式（章节旁出现 ↑↓）"
              : "当前视图不支持调整章节顺序"
          }
          className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 text-[12px] transition-colors disabled:opacity-50 ${
            sortMode
              ? "bg-brand-soft text-brand font-medium"
              : "text-text-soft hover:bg-bg"
          }`}
        >
          <IconSort width={14} height={14} />
          {sortMode ? "完成排序" : "章节排序"}
        </button>
      </div>

      {pendingDelete && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
          onClick={() => {
            if (!deleting) setPendingDelete(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-[400px] bg-panel rounded-xl shadow-xl p-5"
          >
            <div className="text-[15px] font-semibold text-text">
              删除章节"{pendingDelete.title}"?
            </div>
            <div className="mt-2 text-[12.5px] text-text-soft leading-relaxed">
              章节会被移到回收站,可在「回收站」中恢复。
            </div>
            {deleteError && (
              <div className="mt-2 text-[12px] text-danger">{deleteError}</div>
            )}
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                onClick={() => setPendingDelete(null)}
                disabled={deleting}
                className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
              >
                取消
              </button>
              <button
                onClick={async () => {
                  if (!onDeleteChapter || !pendingDelete) return;
                  setDeleting(true);
                  setDeleteError(null);
                  try {
                    await onDeleteChapter(pendingDelete.id);
                    setPendingDelete(null);
                  } catch (e) {
                    // 弹窗必须留在原地：关掉 = 用户以为删成功了，
                    // 其实章节还在列表里
                    setDeleteError(
                      formatApiError(e, { fallback: "删除失败，请重试" }),
                    );
                  } finally {
                    setDeleting(false);
                  }
                }}
                disabled={deleting}
                className="px-3 h-9 rounded-lg bg-danger hover:opacity-90 text-white text-[12.5px] font-medium disabled:opacity-60"
              >
                {deleting ? "删除中…" : "删除"}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

function VolumeMenuButton({
  onCreateChapter,
  onEdit,
  onDelete,
}: {
  onCreateChapter?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <span
      className="relative ml-1"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label="卷操作"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((s) => !s);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        className="hidden group-hover:inline-flex w-5 h-5 items-center justify-center rounded text-text-mute hover:bg-border"
      >
        <IconMore width={14} height={14} />
      </button>
      {open && (
        <span className="absolute right-0 top-6 z-20 w-28 bg-panel border border-border rounded-md shadow-lg py-1 text-[12.5px] block">
          {onCreateChapter && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                setOpen(false);
                onCreateChapter();
              }}
              className="w-full text-left px-3 py-1.5 text-brand hover:bg-brand-soft/50 font-medium"
            >
              新建章节
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                setOpen(false);
                onEdit();
              }}
              className="w-full text-left px-3 py-1.5 text-text-soft hover:bg-bg"
            >
              编辑卷
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                setOpen(false);
                onDelete();
              }}
              className="w-full text-left px-3 py-1.5 text-danger hover:bg-danger/10"
            >
              删除卷
            </button>
          )}
        </span>
      )}
    </span>
  );
}
