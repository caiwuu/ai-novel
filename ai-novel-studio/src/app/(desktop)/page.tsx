"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  IconChevronRight,
  IconPlus,
  IconEdit,
  IconSparkle,
  IconNotebook,
  IconOutline,
  IconUsers,
  IconGrid,
  IconRows,
} from "@/components/icons";
import { WorkCardMenu } from "@/components/WorkCardMenu";
import { useToolsHost } from "@/components/tools/ToolsHost";
import { WorkCover } from "@/components/WorkCover";
import { type DashboardResponse, type WorkSummary } from "@/lib/api";
import { chapterLabel } from "@/lib/chapter-label";
import {
  refreshTodayStats,
  useTodayStatsState,
} from "@/lib/hooks/useTodayStats";
import { useListView } from "@/lib/hooks/useListView";
import {
  absoluteTime,
  formatWords,
  progressPercent,
  relativeTime,
} from "@/lib/format";

const STATUS_BADGES: Record<
  WorkSummary["status"],
  { label: string; bg: string; text: string }
> = {
  writing: {
    label: "进行中",
    bg: "bg-gradient-to-br from-[#7e6cf2] to-[#a385ff]",
    text: "text-white",
  },
  paused: {
    label: "已暂停",
    bg: "bg-gradient-to-br from-[#ff8a4c] to-[#ffb27a]",
    text: "text-white",
  },
  done: {
    label: "已完结",
    bg: "bg-panel/85 backdrop-blur",
    text: "text-text",
  },
};

export default function DashboardPage() {
  // 与侧栏「今日创作数据」共用同一份缓存：同屏两块数据来自同一接口，
  // 不能各拉各的（之前页面这份还永不刷新）
  const { data, error } = useTodayStatsState();
  const [worksView, setWorksView] = useListView("grid");
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const { open: openTool, host: toolsHost } = useToolsHost();

  const recentAll = useMemo(
    () => (data?.recent ?? []).filter((w) => !deletedIds.includes(w.id)),
    [data, deletedIds],
  );
  const totalWorks = data
    ? Math.max(0, data.totals.works - deletedIds.length)
    : 0;

  const handleWorkDeleted = (workId: string) => {
    setDeletedIds((ids) => [...ids, workId]);
    void refreshTodayStats();
  };

  return (
    <div className="space-y-6">
      {/* 接口挂掉时只替换受影响的区块，创作工具不依赖 dashboard，照常可用 */}
      {error && !data ? (
        <div className="bg-panel rounded-xl shadow-sm py-14 text-center">
          <div className="text-[14px] font-medium text-danger">
            作品数据加载失败
          </div>
          <div className="text-[12.5px] text-text-mute mt-1">{error}</div>
          <button
            onClick={() => void refreshTodayStats()}
            className="mt-4 px-4 h-8 rounded-md bg-bg hover:bg-border text-[12.5px] text-text-soft"
          >
            重试
          </button>
        </div>
      ) : !data ? (
        <>
          <SectionSkeleton title="继续写作" />
          <SectionSkeleton title="最近更新" />
        </>
      ) : (
        <>
          {/* 第一屏：回到上次写的地方。之前这里是「最近创作」3 张卡，
              和下面「最近更新」是同一批作品，作者要找上次写到哪还得再点两三下 */}
          <section className="grid grid-cols-4 gap-4 items-stretch">
            {data.continueWriting &&
            !deletedIds.includes(data.continueWriting.workId) ? (
              <ContinueCard
                greeting={data.greeting}
                item={data.continueWriting}
              />
            ) : (
              <div className="col-span-3 bg-panel rounded-2xl shadow-sm px-6 py-8 flex flex-col justify-center">
                <div className="text-[18px] font-semibold text-text">
                  {data.greeting.name}，开始你的第一部小说吧
                </div>
                <div className="text-[13px] text-text-soft mt-1.5">
                  写一句话故事，AI 帮你起草设定、角色和三幕大纲，几分钟后就能动笔。
                </div>
              </div>
            )}
            <NewWorkCard />
          </section>

          <section>
            <div className="bg-panel rounded-xl shadow-sm">
              <div className="px-5 py-3.5 flex items-center gap-3 border-b border-border-soft">
                {/* 这里只有最近更新的 8 部，标题不能许诺"我的小说(全部 N 部)" */}
                <div className="text-[14px] font-semibold text-text">
                  最近更新{" "}
                  <span className="text-text-mute font-normal">
                    (最多 8 部)
                  </span>
                </div>
                <Link
                  href="/works"
                  className="flex items-center gap-1 text-[12px] text-text-soft hover:text-brand transition-colors"
                >
                  查看全部 {totalWorks} 部
                  <IconChevronRight width={12} height={12} />
                </Link>
                <div className="ml-auto flex items-center gap-1 bg-bg rounded-md p-0.5">
                  <button
                    onClick={() => setWorksView("grid")}
                    title="卡片视图"
                    aria-label="卡片视图"
                    aria-pressed={worksView === "grid"}
                    className={`w-7 h-7 grid place-items-center rounded transition-colors ${
                      worksView === "grid"
                        ? "bg-panel text-text shadow-sm"
                        : "text-text-soft hover:bg-panel hover:text-text"
                    }`}
                  >
                    <IconGrid width={14} height={14} />
                  </button>
                  <button
                    onClick={() => setWorksView("list")}
                    title="列表视图"
                    aria-label="列表视图"
                    aria-pressed={worksView === "list"}
                    className={`w-7 h-7 grid place-items-center rounded transition-colors ${
                      worksView === "list"
                        ? "bg-panel text-text shadow-sm"
                        : "text-text-soft hover:bg-panel hover:text-text"
                    }`}
                  >
                    <IconRows width={14} height={14} />
                  </button>
                </div>
              </div>
              {recentAll.length === 0 ? (
                <div className="px-5 py-12 text-center text-[12.5px] text-text-mute">
                  还没有作品。
                  <Link href="/works/new" className="ml-1 text-brand hover:underline">
                    新建第一部小说 →
                  </Link>
                </div>
              ) : worksView === "list" ? (
                <WorksTable rows={recentAll} onDeleted={handleWorkDeleted} />
              ) : (
                <div className="p-4 grid grid-cols-4 gap-4">
                  {recentAll.map((w) => (
                    <RecentCard
                      key={w.id}
                      work={w}
                      onDeleted={handleWorkDeleted}
                    />
                  ))}
                </div>
              )}
            </div>
          </section>
        </>
      )}

      <section>
        <div className="flex items-center mb-3">
          <h2 className="text-[16px] font-semibold tracking-tight">创作工具</h2>
        </div>
        <div className="grid grid-cols-4 gap-4">
          <ToolCard
            icon={<IconSparkle width={18} height={18} />}
            color="from-purple-100 to-purple-50 text-brand"
            title="灵感生成器"
            desc="AI 帮你激发创意灵感"
            onClick={() => openTool("inspire_seeds")}
          />
          <ToolCard
            icon={<IconNotebook width={18} height={18} />}
            color="from-blue-100 to-blue-50 text-blue-500"
            title="设定生成器"
            desc="快速生成世界与设定"
            onClick={() => openTool("world_batch")}
          />
          <ToolCard
            icon={<IconOutline width={18} height={18} />}
            color="from-pink-100 to-pink-50 text-pink-500"
            title="大纲生成器"
            desc="AI 生成完整故事大纲"
            onClick={() => openTool("outline_gen")}
          />
          <ToolCard
            icon={<IconUsers width={18} height={18} />}
            color="from-orange-100 to-orange-50 text-orange-500"
            title="角色生成器"
            desc="一键生成角色设定"
            onClick={() => openTool("character_batch")}
          />
        </div>
      </section>
      {toolsHost}
    </div>
  );
}


function SectionSkeleton({ title }: { title: string }) {
  return (
    <div>
      <div className="flex items-center mb-3">
        <h2 className="text-[16px] font-semibold tracking-tight text-text-mute">
          {title}
        </h2>
      </div>
      <div className="grid grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-panel rounded-2xl shadow-sm h-72 animate-pulse" />
        ))}
      </div>
    </div>
  );
}

function RecentCard({
  work,
  onDeleted,
}: {
  work: WorkSummary;
  onDeleted: (workId: string) => void;
}) {
  const badge = STATUS_BADGES[work.status];
  const percent = progressPercent(work.progress);

  return (
    <Link
      href={`/write?work=${work.id}`}
      className="group relative flex flex-col bg-panel rounded-2xl shadow-sm overflow-hidden hover:shadow-lg hover:-translate-y-0.5 transition-all border border-border-soft/60"
    >
      <div className="relative">
        <WorkCover
          color={work.coverColor}
          icon={work.coverIcon}
          size="lg"
          className="h-44"
        />
        <div
          className={`absolute left-3 top-3 px-2.5 py-1 rounded-md text-[11.5px] font-medium ${badge.bg} ${badge.text} shadow-sm`}
        >
          {badge.label}
        </div>
        <div className="absolute right-3 top-3">
          <WorkCardMenu
            workId={work.id}
            workTitle={work.title}
            onDeleted={onDeleted}
            variant="dark"
          />
        </div>
      </div>

      <div className="p-3.5 flex flex-col flex-1">
        <div className="font-semibold text-[15px] text-text truncate">
          {work.title}
        </div>
        <div className="mt-1 text-[11.5px] text-text-mute truncate">
          {work.tags.length ? work.tags.join(" · ") : "未设置标签"}
        </div>

        <div className="mt-3 flex items-baseline justify-between">
          <div
            className="text-[13px] text-text font-semibold tabular-nums"
            title={`${work.words.toLocaleString()} 字`}
          >
            {formatWords(work.words)}
            <span className="text-[11px] text-text-mute font-normal ml-0.5">
              字
            </span>
          </div>
          <div className="text-[12.5px] text-brand font-semibold tabular-nums">
            {percent}%
          </div>
        </div>
        <div className="mt-1.5 h-1.5 bg-bg rounded-full overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-brand to-[#a385ff] rounded-full"
            style={{ width: `${percent}%` }}
          />
        </div>

        <div
          className="mt-3 pt-2.5 border-t border-border-soft text-[11px] text-text-mute"
          title={absoluteTime(work.lastEditAt)}
        >
          上次编辑 {relativeTime(work.lastEditAt)}
        </div>
      </div>
    </Link>
  );
}

function ContinueCard({
  greeting,
  item,
}: {
  greeting: DashboardResponse["greeting"];
  item: NonNullable<DashboardResponse["continueWriting"]>;
}) {
  const href = `/write?work=${encodeURIComponent(item.workId)}&chapter=${encodeURIComponent(item.chapterId)}`;
  return (
    <Link
      href={href}
      className="group col-span-3 bg-panel rounded-2xl shadow-sm hover:shadow-md transition-shadow px-6 py-5 flex flex-col"
    >
      <div className="text-[12.5px] text-text-mute">
        {greeting.name}，{greeting.subtitle}
      </div>
      <div className="mt-2 flex items-baseline gap-2 min-w-0">
        <span className="text-[18px] font-semibold text-text truncate">
          {item.workTitle}
        </span>
        <span className="text-[13px] text-text-soft shrink-0">
          {chapterLabel(item.chapterNumber, item.chapterTitle, { maxTitle: 16 })}
        </span>
      </div>
      <div className="mt-3 flex-1 text-[13px] leading-relaxed text-text-soft">
        {item.tail ? (
          <>
            <span className="text-text-mute">上次写到：</span>…{item.tail}
          </>
        ) : (
          <span className="text-text-mute">这一章还是空的，从开头写起。</span>
        )}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <span className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg bg-brand text-white text-[13px] font-medium group-hover:opacity-90">
          <IconEdit width={14} height={14} />
          继续写作
        </span>
        <span className="text-[12px] text-text-mute">
          本章 {formatWords(item.wordCount)} 字 · {relativeTime(item.updatedAt)} 编辑
        </span>
      </div>
    </Link>
  );
}

function NewWorkCard() {
  return (
    <Link
      href="/works/new"
      className="group rounded-2xl border border-dashed border-border-soft hover:border-brand hover:bg-brand-soft/40 transition-colors flex flex-col items-center justify-center gap-3 text-text-soft hover:text-brand py-10"
    >
      <div className="w-14 h-14 rounded-full bg-brand-soft text-brand grid place-items-center transition-transform group-hover:scale-105">
        <IconPlus width={22} height={22} />
      </div>
      <div className="text-[14px] font-semibold text-text group-hover:text-brand">
        新建小说
      </div>
      <div className="text-[11.5px] text-text-mute">开启新的创作之旅</div>
    </Link>
  );
}

function WorksTable({
  rows,
  onDeleted,
}: {
  rows: WorkSummary[];
  onDeleted: (workId: string) => void;
}) {
  return (
    <table className="w-full table-fixed text-[12.5px]">
      <thead className="text-[11.5px] text-text-mute">
        <tr>
          <th className="text-left font-medium px-5 py-2.5 w-[28%] whitespace-nowrap">小说名</th>
          <th className="text-left font-medium px-3 py-2.5 whitespace-nowrap">类型</th>
          <th className="text-left font-medium px-3 py-2.5 w-[96px] whitespace-nowrap">字数</th>
          <th className="text-left font-medium px-3 py-2.5 w-[18%] whitespace-nowrap">进度</th>
          <th className="text-left font-medium px-3 py-2.5 w-[108px] whitespace-nowrap">上次编辑</th>
          <th className="text-right font-medium px-5 py-2.5 w-[144px] whitespace-nowrap">操作</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((w) => {
          const percent = progressPercent(w.progress);
          return (
            <tr
              key={w.id}
              className="border-t border-border-soft hover:bg-bg/60 transition-colors"
            >
              <td className="px-5 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <WorkCover
                    color={w.coverColor}
                    icon={w.coverIcon}
                    size="sm"
                    className="!w-8 !h-8 !rounded-lg shrink-0"
                  />
                  <span className="font-medium text-text truncate">
                    {w.title}
                  </span>
                </div>
              </td>
              <td className="px-3 py-3 text-text-soft truncate" title={w.tags.join(" · ")}>
                {w.tags.length ? w.tags.join(" · ") : "—"}
              </td>
              <td
                className="px-3 py-3 text-text-soft whitespace-nowrap tabular-nums"
                title={`${w.words.toLocaleString()} 字`}
              >
                {formatWords(w.words)}
              </td>
              <td className="px-3 py-3">
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-1.5 bg-bg rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-brand to-pink-400 rounded-full"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <span className="text-text-soft tabular-nums w-9 text-right">
                    {percent}%
                  </span>
                </div>
              </td>
              <td
                className="px-3 py-3 text-text-soft whitespace-nowrap"
                title={absoluteTime(w.lastEditAt)}
              >
                {relativeTime(w.lastEditAt)}
              </td>
              <td className="px-5 py-3">
                <div className="flex items-center justify-end gap-1.5">
                  <Link
                    href={`/write?work=${w.id}`}
                    className="flex items-center gap-1 px-2.5 h-7 rounded-md text-brand bg-brand-soft hover:bg-brand hover:text-white text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    <IconEdit width={12} height={12} />
                    继续创作
                  </Link>
                  <WorkCardMenu
                    workId={w.id}
                    workTitle={w.title}
                    onDeleted={onDeleted}
                    variant="plain"
                  />
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ToolCard({
  icon,
  color,
  title,
  desc,
  onClick,
}: {
  icon: React.ReactNode;
  color: string;
  title: string;
  desc: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="bg-panel rounded-xl shadow-sm p-4 flex items-center gap-3 hover:shadow-md hover:border-brand transition-all border border-transparent text-left"
    >
      <div
        className={`w-11 h-11 rounded-xl bg-gradient-to-br ${color} grid place-items-center shrink-0`}
      >
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-semibold text-text">{title}</div>
        <div className="text-[11.5px] text-text-mute mt-0.5 truncate">
          {desc}
        </div>
      </div>
    </button>
  );
}

