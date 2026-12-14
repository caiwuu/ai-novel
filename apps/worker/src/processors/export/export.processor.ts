/**
 * §9 M5 Export 处理器。
 *
 * 4 格式：
 *   - txt：纯文本，章之间用空行 + 章节标题分隔。
 *   - markdown：每章一个 .md 文件，整体打 zip。
 *   - epub：用 epub-gen-memory 写出 .epub。
 *   - pdf：用 puppeteer 渲染 HTML 模板 → PDF（含中文字体）。
 *   - report_pdf：以 AnalysisReport.payload 渲染体检报告 PDF。
 *
 * 处理流程：
 *   1) 拉作品 + 章节（按 scope 收敛）
 *   2) 各 format 独立分支生成临时文件
 *   3) 移到 EXPORTS_ROOT/<userId>/<taskId><ext>，写 expiresAt（30min）
 *   4) markSucceeded，发通知（在 api 边由轮询拿）
 */
import type { Job } from "bullmq";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { getPrisma } from "../../db";
import { pmToMarkdown, pmToParagraphs, pmToPlainText, type PMDoc } from "./pm-text";

export interface ExportJobData {
  taskId: string;
}

const EXPORTS_ROOT =
  process.env.EXPORTS_ROOT || path.resolve(process.cwd(), "data/exports");
const DOWNLOAD_TTL_MS = 30 * 60 * 1000;

export async function processExportJob(job: Job<ExportJobData>): Promise<void> {
  const { taskId } = job.data;
  const prisma = getPrisma();

  const task = await prisma.exportTask.findUnique({
    where: { id: taskId },
    include: {
      work: {
        select: {
          id: true,
          title: true,
          coreDesire: true,
          coreObstacle: true,
          coreFlaw: true,
          coreConflict: true,
          coreCost: true,
          genre: true,
          tags: true,
        },
      },
    },
  });
  if (!task) throw new Error(`ExportTask ${taskId} missing`);
  if (task.status === "succeeded") return; // 幂等

  await prisma.exportTask.update({
    where: { id: taskId },
    data: { status: "running", progress: 5, startedAt: new Date() },
  });

  try {
    // 拉章节
    const chapters = await fetchChapters(task);

    await prisma.exportTask.update({
      where: { id: taskId },
      data: { progress: 30 },
    });

    if (chapters.length === 0) {
      throw new Error("EXPORT_EMPTY: no written chapters in scope");
    }

    // 输出文件
    const outDir = path.join(EXPORTS_ROOT, task.userId);
    await fs.mkdir(outDir, { recursive: true });

    let outFile: string;
    let mime: string;

    switch (task.format) {
      case "txt":
        outFile = path.join(outDir, `${taskId}.txt`);
        mime = "text/plain; charset=utf-8";
        await renderTxt(outFile, task.work.title, chapters);
        break;
      case "markdown":
        outFile = path.join(outDir, `${taskId}.zip`);
        mime = "application/zip";
        await renderMarkdownZip(outFile, task.work.title, chapters);
        break;
      case "epub":
        outFile = path.join(outDir, `${taskId}.epub`);
        mime = "application/epub+zip";
        await renderEpub(outFile, task.work.title, chapters);
        break;
      case "pdf":
        outFile = path.join(outDir, `${taskId}.pdf`);
        mime = "application/pdf";
        await renderBookPdf(outFile, task.work.title, chapters);
        break;
      case "report_pdf":
        outFile = path.join(outDir, `${taskId}.pdf`);
        mime = "application/pdf";
        await renderReportPdf(outFile, task);
        break;
      default:
        throw new Error(`EXPORT_UNSUPPORTED_FORMAT: ${task.format}`);
    }

    const stat = await fs.stat(outFile);

    await prisma.exportTask.update({
      where: { id: taskId },
      data: {
        status: "succeeded",
        progress: 100,
        filePath: outFile,
        fileMime: mime,
        fileSizeBytes: stat.size,
        expiresAt: new Date(Date.now() + DOWNLOAD_TTL_MS),
        finishedAt: new Date(),
      },
    });

    // 发通知（task.completed）
    await prisma.notification.create({
      data: {
        id: `n_${taskId}`,
        userId: task.userId,
        category: "task",
        title: `《${task.work.title}》导出完成`,
        summary: `${labelOfFormat(task.format)} · ${formatBytes(stat.size)} · 链接 30 分钟内有效`,
        link: `/api/v1/exports/${taskId}/download`,
        refTaskId: taskId,
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const code = msg.split(":")[0]?.trim() || "EXPORT_FAILED";
    await prisma.exportTask.update({
      where: { id: taskId },
      data: {
        status: "failed",
        errorCode: code,
        errorMessage: msg,
        finishedAt: new Date(),
      },
    });
    await prisma.notification.create({
      data: {
        id: `n_${taskId}`,
        userId: task.userId,
        category: "task",
        title: `《${task.work.title}》导出失败`,
        summary: msg.slice(0, 160),
        refTaskId: taskId,
      },
    });
    throw e;
  }
}

interface ChapterRow {
  number: number;
  title: string;
  contentJson: PMDoc | null;
  plainText: string;
  wordCount: number;
}

/**
 * 去掉标题自带的「第N章」前缀（与前端 lib/chapter-label 同一规则）：
 * 导出再拼「第 N 章 · 」就成了「第 1 章 · 第1章 序章」
 */
const LEADING_CHAPTER_NO =
  /^\s*第\s*[0-9０-９零〇一二三四五六七八九十百千两]+\s*[章回节]\s*[·・:：\-—、.]*\s*/;
function chapterTitleBody(title: string): string {
  return (title ?? "").replace(LEADING_CHAPTER_NO, "").trim();
}

/** 「第 N 章 · 标题」；标题本身就只是章号时只留「第 N 章」 */
function chapterHeading(c: { number: number; title: string }): string {
  return c.title ? `第 ${c.number} 章 · ${c.title}` : `第 ${c.number} 章`;
}

async function fetchChapters(task: {
  workId: string;
  scope: string;
  scopeId: string | null;
}): Promise<ChapterRow[]> {
  const prisma = getPrisma();
  const where: {
    workId: string;
    deletedAt: null;
    volumeId?: string;
    id?: string;
  } = { workId: task.workId, deletedAt: null };
  if (task.scope === "volume" && task.scopeId) where.volumeId = task.scopeId;
  if (task.scope === "chapter" && task.scopeId) where.id = task.scopeId;
  // 阅读顺序 = 卷序 + 卷内序。chapter.order 在每卷里从 1 重新数，
  // 只按它排会把多卷作品导成「卷一第1章、卷二第1章、卷一第2章…」
  const rows = await prisma.chapter.findMany({
    where,
    orderBy: [{ volume: { order: "asc" } }, { order: "asc" }],
    select: { number: true, title: true, contentJson: true, plainText: true, wordCount: true },
  });
  // 整书 / 整卷导出跳过还没写的章：大纲导入会建出一串空章，
  // 导出来就是一串光秃秃的章名，交稿前还得手删。单章导出照常（作者点名要的）
  const kept =
    task.scope === "chapter"
      ? rows
      : rows.filter((r) => (r.plainText ?? "").trim().length > 0);
  return kept.map((r) => ({
    number: r.number,
    title: chapterTitleBody(r.title),
    contentJson: r.contentJson as PMDoc | null,
    plainText: r.plainText ?? "",
    wordCount: r.wordCount,
  }));
}

// ============================================================================
// txt
// ============================================================================
async function renderTxt(outFile: string, workTitle: string, chapters: ChapterRow[]): Promise<void> {
  const parts: string[] = [`《${workTitle}》`, ""];
  for (const c of chapters) {
    parts.push(chapterHeading(c));
    parts.push("");
    parts.push(c.plainText || pmToPlainText(c.contentJson));
    parts.push("");
    parts.push("---");
    parts.push("");
  }
  await fs.writeFile(outFile, parts.join("\n"), "utf-8");
}

// ============================================================================
// markdown (zip)
// ============================================================================
async function renderMarkdownZip(
  outFile: string,
  workTitle: string,
  chapters: ChapterRow[],
): Promise<void> {
  const archiver = (await import("archiver")).default;
  const fsSync = await import("node:fs");
  const out = fsSync.createWriteStream(outFile);
  const ar = archiver("zip", { zlib: { level: 9 } });
  const done = new Promise<void>((resolve, reject) => {
    out.on("close", () => resolve());
    out.on("error", reject);
    ar.on("error", reject);
  });
  ar.pipe(out);

  // README.md：作品标题 + 章节列表
  const readme = [`# ${workTitle}`, "", "## 目录", ""];
  for (const c of chapters) {
    const filename = chapterMdFilename(c);
    readme.push(`- [${chapterHeading(c)}](./${filename})`);
  }
  ar.append(readme.join("\n"), { name: "README.md" });

  for (const c of chapters) {
    const md = `# ${chapterHeading(c)}\n\n${pmToMarkdown(c.contentJson) || c.plainText}\n`;
    ar.append(md, { name: chapterMdFilename(c) });
  }
  await ar.finalize();
  await done;
}

function chapterMdFilename(c: { number: number; title: string }): string {
  const safeTitle = c.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 40);
  return `第${String(c.number).padStart(3, "0")}章-${safeTitle}.md`;
}

// ============================================================================
// epub
// ============================================================================
async function renderEpub(outFile: string, workTitle: string, chapters: ChapterRow[]): Promise<void> {
  const { EPub } = await import("epub-gen-memory");

  const epubChapters = chapters.map((c) => ({
    title: chapterHeading(c),
    content: paragraphsToHtml(c.contentJson, c.plainText),
  }));

  const buffer = await new EPub(
    {
      title: workTitle,
      author: "AI 小说工坊",
      lang: "zh-CN",
      tocTitle: "目录",
    },
    epubChapters,
  ).genEpub();

  await fs.writeFile(outFile, buffer);
}

function paragraphsToHtml(doc: PMDoc | null, fallbackText: string): string {
  const ps = pmToParagraphs(doc);
  if (ps.length === 0) {
    // 没有 contentJson 就直接按 plainText 拆段
    return fallbackText
      .split(/\n+/)
      .filter(Boolean)
      .map((line) => `<p>${escapeHtml(line)}</p>`)
      .join("\n");
  }
  return ps
    .map((p) => {
      if (p.kind === "heading") {
        const lvl = Math.min(6, Math.max(1, p.level ?? 2));
        return `<h${lvl}>${escapeHtml(p.text)}</h${lvl}>`;
      }
      if (p.kind === "blockquote") {
        return `<blockquote><p>${escapeHtml(p.text)}</p></blockquote>`;
      }
      if (p.kind === "rule") return "<hr/>";
      return `<p>${escapeHtml(p.text)}</p>`;
    })
    .join("\n");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ============================================================================
// pdf （puppeteer-core + 系统 chromium 太重；先用 pdfkit 写中文 PDF）
// ============================================================================
async function renderBookPdf(outFile: string, workTitle: string, chapters: ChapterRow[]): Promise<void> {
  const PDFDocument = (await import("pdfkit")).default;
  const fsSync = await import("node:fs");

  const doc = new PDFDocument({
    size: "A5",
    margins: { top: 56, bottom: 56, left: 48, right: 48 },
    info: { Title: workTitle, Author: "AI 小说工坊" },
  });
  const out = fsSync.createWriteStream(outFile);
  const done = new Promise<void>((resolve, reject) => {
    out.on("finish", () => resolve());
    out.on("error", reject);
  });
  doc.pipe(out);

  // 中文字体（必须）：worker 容器 / 本机系统字体
  const font = await pickCjkFont();
  if (font) {
    // pdfkit + .ttc：第三参 = 集合内具体 family 名；subset 由 fontkit 决定。
    // 个别 .ttc 在 createSubset 时会崩，这里 try/catch 兜底走"无子集"。
    try {
      doc.registerFont("body", font.path, font.family).font("body");
    } catch {
      // ignore
    }
  }

  // 封面
  doc.fontSize(28).text(workTitle, { align: "center" });
  doc.moveDown(2);
  doc.fontSize(11).text("AI 小说工坊导出", { align: "center" });
  doc.addPage();

  for (const c of chapters) {
    doc.fontSize(18).text(chapterHeading(c), { align: "left" });
    doc.moveDown(1);
    doc.fontSize(11);
    const ps = pmToParagraphs(c.contentJson);
    if (ps.length === 0) {
      doc.text(c.plainText, { paragraphGap: 6, indent: 24 });
    } else {
      for (const p of ps) {
        if (p.kind === "rule") {
          doc.moveDown(0.5).text("———————", { align: "center" }).moveDown(0.5);
          continue;
        }
        if (p.kind === "heading") {
          doc.fontSize(14).text(p.text, { paragraphGap: 4 }).fontSize(11);
          continue;
        }
        if (p.kind === "blockquote") {
          doc.fillColor("#666").text(p.text, { indent: 24, paragraphGap: 6 }).fillColor("black");
          continue;
        }
        if (p.text) doc.text(p.text, { indent: 24, paragraphGap: 6 });
      }
    }
    doc.addPage();
  }

  doc.end();
  await done;
}

/**
 * .ttc (TrueType Collection) 文件包含多个字体，pdfkit 注册时需要指定具体 family 名。
 * 我们按"系统常见 → 通用 fallback"顺序尝试。
 */
async function pickCjkFont(): Promise<{ path: string; family: string } | null> {
  const candidates: Array<{ path: string; family: string }> = [
    { path: "/System/Library/Fonts/PingFang.ttc", family: "PingFangSC-Regular" },
    { path: "/System/Library/Fonts/STHeiti Medium.ttc", family: "STHeitiSC-Medium" },
    { path: "/System/Library/Fonts/Hiragino Sans GB.ttc", family: "HiraginoSansGB-W3" },
    {
      path: "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
      family: "NotoSerifCJKsc-Regular",
    },
    {
      path: "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
      family: "NotoSansCJKsc-Regular",
    },
  ];
  for (const c of candidates) {
    try {
      await fs.access(c.path);
      return c;
    } catch {
      /* keep trying */
    }
  }
  return null;
}

// ============================================================================
// report_pdf — 体检报告
// ============================================================================
async function renderReportPdf(
  outFile: string,
  task: { workId: string; userId: string; work: { title: string } },
): Promise<void> {
  const prisma = getPrisma();
  const report = await prisma.analysisReport.findFirst({
    where: { workId: task.workId },
    orderBy: { generatedAt: "desc" },
  });
  if (!report) {
    throw new Error("REPORT_NOT_FOUND: 请先运行作品体检（POST /works/:id/analyze）");
  }

  const PDFDocument = (await import("pdfkit")).default;
  const fsSync = await import("node:fs");
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 56, bottom: 56, left: 56, right: 56 },
    info: { Title: `《${task.work.title}》体检报告`, Author: "AI 小说工坊" },
  });
  const out = fsSync.createWriteStream(outFile);
  const done = new Promise<void>((resolve, reject) => {
    out.on("finish", () => resolve());
    out.on("error", reject);
  });
  doc.pipe(out);

  const font = await pickCjkFont();
  if (font) {
    try {
      doc.registerFont("body", font.path, font.family).font("body");
    } catch {
      // ignore
    }
  }

  const payload = report.payload as {
    overallScore?: number;
    metrics?: Array<{ name: string; current: number; baseline: number; betterThanBaseline: boolean; unit: string }>;
    issuesSummary?: { high: number; mid: number; low: number };
    pacing?: unknown;
    core?: unknown;
    basis?: { chapters: number; words: number; digestCovered: number };
  };

  doc.fontSize(22).text(`《${task.work.title}》体检报告`, { align: "center" });
  doc.moveDown(0.5);
  doc.fontSize(10).fillColor("#888").text(
    `生成时间：${new Date(report.generatedAt).toLocaleString("zh-CN")}`,
    { align: "center" },
  );
  doc.fillColor("black").moveDown(2);

  doc.fontSize(16).text(`综合评分：${payload.overallScore ?? "-"} / 100`);
  doc.moveDown(1);

  if (payload.basis) {
    doc.fontSize(11).fillColor("#666").text(
      `基于 ${payload.basis.chapters} 章 / ${payload.basis.words} 字 / 摘要覆盖 ${payload.basis.digestCovered}/${payload.basis.chapters}`,
    );
    doc.fillColor("black").moveDown(1);
  }

  doc.fontSize(14).text("关键指标").moveDown(0.5);
  doc.fontSize(11);
  for (const m of payload.metrics ?? []) {
    const arrow = m.betterThanBaseline ? "↑" : "↓";
    doc.text(
      `${m.name.padEnd(8, "　")}    当前 ${m.current}（基线 ${m.baseline}） ${arrow}`,
    );
  }
  doc.moveDown(1);

  if (payload.issuesSummary) {
    doc.fontSize(14).text("问题分布").moveDown(0.5);
    doc.fontSize(11).text(
      `高风险 ${payload.issuesSummary.high} 条 · 中风险 ${payload.issuesSummary.mid} 条 · 低风险 ${payload.issuesSummary.low} 条`,
    );
    doc.moveDown(1);
  }

  // 取最近 20 条 issues 详情
  const issues = await prisma.consistencyIssue.findMany({
    where: { workId: task.workId, resolvedAt: null },
    orderBy: [{ level: "asc" }, { createdAt: "desc" }],
    take: 20,
    select: { level: true, category: true, title: true, detail: true, fix: true },
  });
  if (issues.length > 0) {
    doc.fontSize(14).text("待修问题（前 20）").moveDown(0.5);
    doc.fontSize(10);
    for (const it of issues) {
      doc.fillColor(levelColor(it.level)).text(`[${it.level}] ${it.title}`);
      doc.fillColor("black").text(it.detail ?? "（无详情）", { indent: 16 });
      if (it.fix) doc.fillColor("#666").text(`建议：${it.fix}`, { indent: 16 }).fillColor("black");
      doc.moveDown(0.5);
    }
  }

  doc.end();
  await done;
}

function levelColor(level: string): string {
  if (level === "high") return "#c0392b";
  if (level === "mid") return "#d68910";
  return "#7f8c8d";
}

function labelOfFormat(format: string): string {
  switch (format) {
    case "txt":
      return "TXT 全文";
    case "markdown":
      return "Markdown 分章 zip";
    case "epub":
      return "EPUB 电子书";
    case "pdf":
      return "PDF 全书";
    case "report_pdf":
      return "体检报告 PDF";
    default:
      return format;
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
