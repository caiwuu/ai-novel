"use client";

import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { splitManuscript, type ManuscriptChapter } from "@ai-novel/shared";
import { apiImpact } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";

/** 旧 TXT 很多是 GBK：先按 UTF-8 严格解，解不开再按 GB18030 */
async function readText(f: File): Promise<string> {
  const buf = await f.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("gb18030").decode(buf);
  }
}

const sizeOf = (c: ManuscriptChapter) => c.paragraphs.reduce((n, p) => n + p.length, 0);

/** 我的小说 → 导入旧稿：选 TXT → 看切得对不对 → 新建一部作品 */
export function ManuscriptImport() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{ title: string; chapters: ManuscriptChapter[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async (f: File | undefined) => {
    if (inputRef.current) inputRef.current.value = "";
    if (!f) return;
    setError(null);
    try {
      const chapters = splitManuscript(await readText(f));
      setDraft({ title: f.name.replace(/\.[^.]+$/, "").slice(0, 60), chapters });
      if (!chapters.length) setError("这个文件里没有文字。");
    } catch {
      setDraft({ title: f.name, chapters: [] });
      setError("文件读不出来，请另存为 TXT 后再试。");
    }
  };

  const run = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiImpact.importManuscript(draft);
      router.push(`/impact?work=${r.workId}`);
    } catch (e) {
      setError(formatApiError(e, { fallback: "导入失败，请重试" }));
      setBusy(false);
    }
  };

  const total = draft?.chapters.reduce((n, c) => n + sizeOf(c), 0) ?? 0;
  const longest = Math.max(0, ...(draft?.chapters.map(sizeOf) ?? []));

  return (
    <>
      <input ref={inputRef} type="file" accept=".txt,text/plain" className="hidden" aria-label="选择旧稿文件" onChange={(e) => void pick(e.target.files?.[0])} />
      <button
        onClick={() => inputRef.current?.click()}
        className="ml-auto h-9 px-4 rounded-lg border border-border bg-panel text-[13px] text-text-soft hover:text-text hover:border-brand"
      >
        导入旧稿（TXT）
      </button>
      {draft && createPortal(
        <div className="fixed inset-0 z-50 bg-black/40 grid place-items-center p-4" role="dialog" aria-modal="true" aria-label="导入旧稿">
          <div className="w-full max-w-[560px] bg-panel rounded-xl shadow-xl p-5 space-y-3">
            <h2 className="text-[16px] font-semibold">导入旧稿</h2>
            <label className="block text-[12.5px] text-text-soft">
              书名
              <input
                value={draft.title}
                maxLength={60}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                className="mt-1 w-full h-9 px-3 rounded-lg border border-border bg-bg text-[13px] text-text outline-none focus:border-brand"
              />
            </label>
            {draft.chapters.length > 0 && (
              <>
                <p className="text-[12.5px] text-text-soft">
                  认出 {draft.chapters.length} 章，约 {total.toLocaleString()} 字。请看看切得对不对：
                </p>
                <ul className="max-h-[260px] overflow-auto rounded-lg border border-border-soft divide-y divide-border-soft text-[12.5px]">
                  {draft.chapters.map((c, i) => (
                    <li key={i} className="px-3 py-1.5 flex gap-2">
                      <span className="flex-1 truncate">{c.volume && <span className="text-text-mute">{c.volume} · </span>}{c.title}</span>
                      <span className="text-text-mute tabular-nums">{sizeOf(c).toLocaleString()} 字</span>
                    </li>
                  ))}
                </ul>
                {longest > 20_000 && (
                  <p className="text-[12.5px] text-warn">
                    有一章超过 2 万字，可能是章节标题没认出来。标题单独占一行、写成“第一章 标题”就能认出。
                  </p>
                )}
              </>
            )}
            {error && <p className="text-[12.5px] text-danger">{error}</p>}
            <p className="text-[12px] text-text-mute">会新建一部作品，不影响你现有的内容。</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setDraft(null)} disabled={busy} className="h-9 px-4 rounded-lg text-[13px] text-text-soft hover:text-text disabled:opacity-50">取消</button>
              <button onClick={() => void run()} disabled={busy || !draft.chapters.length || !draft.title.trim()} className="h-9 px-4 rounded-lg bg-brand text-white text-[13px] font-medium hover:bg-brand-strong disabled:opacity-50">
                {busy ? "导入中…" : "导入"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
