"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { BackupImportResult } from "@ai-novel/shared";
import { apiBackup } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";

/**
 * 设置 → 数据：从 JSON 备份恢复。
 *
 * 导入一律是「副本」：换新 id、不覆盖现有作品，所以不需要"会覆盖你的数据"那种吓人的确认。
 * 但仍然先让作者看一眼备份里有什么，再点确认——误选了别的 JSON 文件时能在这一步发现。
 */
export function BackupImport() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; text: string; summary: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BackupImportResult | null>(null);

  const pick = async (f: File | undefined) => {
    setError(null);
    setResult(null);
    setFile(null);
    if (!f) return;
    try {
      const text = await f.text();
      const data = JSON.parse(text) as Record<string, unknown> & { meta?: { app?: string; exportedAt?: string } };
      if (data?.meta?.app !== "ai-novel-studio") {
        setError("这不是 AI 小说工坊导出的备份文件");
        return;
      }
      const n = (k: string) => (Array.isArray(data[k]) ? (data[k] as unknown[]).length : 0);
      const when = data.meta.exportedAt ? new Date(data.meta.exportedAt).toLocaleString("zh-CN") : "未知时间";
      setFile({
        name: f.name,
        text,
        summary: `${when} 导出 · ${n("works")} 部作品 · ${n("chapters")} 章 · ${n("characters")} 个角色 · ${n("worldEntries")} 条设定`,
      });
    } catch {
      setError("文件不是有效的 JSON");
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const run = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await apiBackup.importText(file.text));
      setFile(null);
    } catch (e) {
      setError(formatApiError(e, { fallback: "导入失败，请重试" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => pick(e.target.files?.[0])}
      />
      {!file && (
        <button
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="px-3 h-8 rounded-md border border-border text-[12px] text-text-soft hover:text-text hover:border-brand disabled:opacity-50"
        >
          选择备份文件…
        </button>
      )}
      {file && (
        <div className="rounded-md border border-border-soft bg-bg px-3 py-2 space-y-2">
          <div className="text-[12px] text-text truncate">{file.name}</div>
          <div className="text-[11.5px] text-text-mute">{file.summary}</div>
          <div className="text-[11.5px] text-text-mute">
            作品会以副本导入（同名作品自动加「（导入）」后缀），不会改动你现有的任何内容。
          </div>
          <div className="flex gap-2">
            <button
              onClick={run}
              disabled={busy}
              className="px-3 h-7 rounded-md bg-brand text-white text-[12px] hover:bg-brand-strong disabled:opacity-50"
            >
              {busy ? "导入中…" : "开始导入"}
            </button>
            <button
              onClick={() => setFile(null)}
              disabled={busy}
              className="px-3 h-7 rounded-md border border-border text-[12px] text-text-soft hover:text-text disabled:opacity-50"
            >
              取消
            </button>
          </div>
        </div>
      )}
      {error && <div className="text-[12px] text-danger">{error}</div>}
      {result && (
        <div className="rounded-md border border-success/30 bg-success/5 px-3 py-2 text-[12px] text-text-soft space-y-1">
          <div className="text-success font-medium">
            已导入 {result.works} 部作品 · {result.chapters} 章
          </div>
          <div className="text-text-mute text-[11.5px]">
            角色 {result.characters} · 设定 {result.worldEntries} · 伏笔 {result.foreshadows} · 关系{" "}
            {result.relations} · 灵感 {result.inspirations} · 素材 {result.materials}
            {result.skipped > 0 && ` · 跳过 ${result.skipped} 条（回收站内容或与现有灵感/素材重复）`}
            {result.settingsApplied && " · 已套用备份中的设置"}
          </div>
          {result.workIds.length === 1 ? (
            <Link href={`/write?work=${result.workIds[0]}`} className="text-brand hover:underline">
              打开导入的作品 →
            </Link>
          ) : result.workIds.length > 1 ? (
            <Link href="/works" className="text-brand hover:underline">
              去「我的小说」查看 →
            </Link>
          ) : null}
        </div>
      )}
    </div>
  );
}
