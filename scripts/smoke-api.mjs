// 全量 API 冒烟：建一部临时作品，按业务线逐条调用 ~200 个断言，结束时永久删除自己建的数据。
// 用法：先以 LLM_MOCK=1 起 api + worker（避免真实 LLM 费用），再 `node scripts/smoke-api.mjs`
// 环境变量 B 可改 API 地址（默认 http://localhost:4000/api/v1）
const B = process.env.B || "http://localhost:4000/api/v1";
const fails = [];
let passes = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, body, expect = [200, 201, 204], label) {
  const res = await fetch(B + path, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  const exp = Array.isArray(expect) ? expect : [expect];
  const name = label || `${method} ${path}`;
  if (!exp.includes(res.status)) {
    fails.push(`${name} -> ${res.status} ${typeof json === "string" ? json.slice(0, 200) : JSON.stringify(json).slice(0, 300)}`);
  } else passes++;
  return { status: res.status, json, headers: res.headers };
}
function check(cond, msg) { if (!cond) fails.push("ASSERT " + msg); else passes++; }

async function waitTask(id, ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const r = await fetch(`${B}/users/me/ai-tasks/${id}`).then((r) => r.json());
    if (["succeeded", "failed", "cancelled"].includes(r.status)) return r;
    await sleep(500);
  }
  return { status: "timeout" };
}
async function expectTaskOk(id, label) {
  const t = await waitTask(id);
  check(t.status === "succeeded", `${label} task ${id} status=${t.status} err=${JSON.stringify(t.error ?? t.errorMessage ?? "").slice(0, 200)}`);
  return t;
}

const doc = (paras) => ({ type: "doc", content: paras.map((p) => p === "---" ? { type: "horizontalRule" } : ({ type: "paragraph", content: [{ type: "text", text: p }] })) });
const LONG = "苏离站在荒寺门口，夜风吹动残破的经幡。燕未央从阴影里走出来，手里握着那枚铜铃。「你终于来了。」她说。苏离没有回答，只是把玉佩攥得更紧。远处传来钟声，一下，两下，三下。";

(async () => {
  // --- basics
  await call("GET", "/health");
  const me = await call("GET", "/auth/me");
  await call("GET", "/dashboard");
  await call("GET", "/works?limit=50");
  await call("GET", "/works?limit=100", undefined, 400, "works limit>50 rejected");

  // --- onboarding full flow
  const ob = await call("POST", "/onboarding", {});
  const obId = ob.json?.id;
  await call("PATCH", `/onboarding/${obId}`, { step: 2, oneLiner: "无名剑客寻找自己的名字", desire: "找回名字", obstacle: "剑门追杀", flaw: "不信任任何人", conflict: "名字与剑谱绑定", cost: "失去唯一的朋友", genre: "武侠", labels: ["江湖"], style: "冷峻" });
  const gen = await call("POST", `/onboarding/${obId}/generate`, {});
  if (gen.json?.parentTaskId) await expectTaskOk(gen.json.parentTaskId, "onboard_seed_all");
  const genState = await call("GET", `/onboarding/${obId}/generation`);
  const obDetail = await call("GET", `/onboarding/${obId}`);
  check((obDetail.json?.generatedChars?.length ?? 0) > 0, "onboarding generated chars");
  check((obDetail.json?.generatedTitles?.length ?? 0) > 0, "onboarding generated titles");
  await call("POST", `/onboarding/${obId}/regenerate-titles`, {});
  await sleep(2500);
  const commit = await call("POST", `/onboarding/${obId}/commit`, { title: "冒烟测试作品" });
  const workId = commit.json?.workId;
  const ch1 = commit.json?.firstChapterId;
  check(!!workId && !!ch1, "commit returns workId/firstChapterId");
  await call("POST", `/onboarding/${obId}/commit`, { title: "冒烟测试作品" }, [200, 201], "commit idempotent");
  await call("DELETE", `/onboarding/${obId}`, undefined, 409, "delete committed draft 409");

  // --- work CRUD
  await call("GET", `/works/${workId}`);
  await call("PATCH", `/works/${workId}`, { coreDesire: "改过的欲求", targetWords: 120000 });
  const w2 = await call("POST", "/works", { title: "直接新建作品" });
  const work2 = w2.json?.id;

  // --- volumes & chapters
  const vols = await call("GET", `/works/${workId}/volumes`);
  check((vols.json?.items ?? vols.json)?.length >= 1, "volumes exist");
  const nv = await call("POST", `/works/${workId}/volumes`, { title: "卷四 · 测试" });
  const volId = nv.json?.id;
  await call("PATCH", `/volumes/${volId}`, { title: "卷四 · 改名" });
  const chs = await call("GET", `/works/${workId}/chapters`);
  let c1 = await call("GET", `/chapters/${ch1}`);
  let ver = c1.json?.version;
  const save = await call("PATCH", `/chapters/${ch1}`, { version: ver, contentJson: doc([LONG, LONG, "---", LONG + "第二场。", LONG]), title: "荒寺", goal: "见到燕未央" });
  ver = save.json?.version;
  await call("PATCH", `/chapters/${ch1}`, { version: 1, title: "冲突" }, 409, "optimistic lock 409");
  const c2r = await call("POST", `/works/${workId}/chapters`, { title: "第二章 测试" });
  const ch2 = c2r.json?.id;
  let c2 = await call("GET", `/chapters/${ch2}`);
  await call("PATCH", `/chapters/${ch2}`, { version: c2.json.version, contentJson: doc([LONG + LONG, LONG]) });
  const c3r = await call("POST", `/works/${workId}/chapters`, { title: "第三章", volumeId: volId });
  const ch3 = c3r.json?.id;
  await call("POST", `/chapters/${ch2}/move`, { direction: "up" });
  await call("POST", `/chapters/${ch2}/move`, { direction: "down" });
  await call("GET", `/chapters/${ch1}/scenes`);
  const scenes = await call("GET", `/works/${workId}/scenes`);
  const sceneList = scenes.json?.items ?? scenes.json ?? [];
  if (sceneList[0]) await call("PATCH", `/scenes/${sceneList[0].id}`, { location: "荒寺", storyTime: "第一夜" });
  // revisions
  const rv = await call("POST", `/chapters/${ch1}/revisions`, { note: "手动快照" });
  const rvs = await call("GET", `/chapters/${ch1}/revisions`);
  const revId = rv.json?.id ?? (rvs.json?.items ?? rvs.json)?.[0]?.id;
  if (revId) {
    await call("GET", `/revisions/${revId}`);
    await call("POST", `/revisions/${revId}/restore`, {});
  }
  // trash & restore chapter
  await call("DELETE", `/chapters/${ch3}`);
  await call("GET", "/trash/chapters");
  await call("POST", `/chapters/${ch3}/restore`, {});

  // --- characters / world / foreshadows / relations
  const chars = await call("GET", `/works/${workId}/characters`);
  const charItems = chars.json?.items ?? chars.json ?? [];
  const nc = await call("POST", `/works/${workId}/characters`, { name: "燕未央", roleType: "heroine", intro: "铜铃少女", aliases: ["阿央"] });
  const charId = nc.json?.id;
  await call("PATCH", `/characters/${charId}`, { intro: null, desire: "找到哥哥" });
  await call("GET", `/characters/${charId}/appearances`);
  const nc2 = await call("POST", `/works/${workId}/characters`, { name: "苏离", roleType: "hero" });
  const rel = await call("POST", `/works/${workId}/relations`, { fromId: charId, toId: nc2.json?.id, type: "宿敌", visible: true });
  await call("GET", `/works/${workId}/relations`);
  if (rel.json?.id) {
    const up = await call("PATCH", `/relations/${rel.json.id}`, { type: "杀师之仇", visible: false, reverse: true });
    check(up.json?.type === "杀师之仇" && up.json?.visible === false && up.json?.fromId === nc2.json?.id, "relation patch type/visible/reverse");
    await call("PATCH", `/relations/${rel.json.id}`, { type: "" }, 400, "relation patch empty type 400");
    const lay = await call("PUT", `/works/${workId}/relation-layout`, { positions: [{ id: charId, x: 12.5, y: -40 }] });
    check(lay.json?.updated === 1, "relation layout saved");
    const chars = await call("GET", `/works/${workId}/characters`);
    check((chars.json ?? []).some((c) => c.id === charId && c.graphX === 12.5 && c.graphY === -40), "character graphX/Y persisted");
    await call("PUT", `/works/${workId}/relation-layout`, { positions: [{ id: charId, x: "a" }] }, 400, "relation layout bad body 400");
    await call("PUT", `/works/${workId}/relation-layout`, { reset: true });
    await call("DELETE", `/relations/${rel.json.id}`);
  }
  const we = await call("POST", `/works/${workId}/world-entries`, { category: "power", title: "铜铃", summary: "摇铃召魂" });
  await call("PATCH", `/world-entries/${we.json?.id}`, { summary: null, forbidden: true });
  await call("GET", `/works/${workId}/world-entries`);
  const fs = await call("POST", `/works/${workId}/foreshadows`, { title: "玉佩的来历", plantedAt: ch1, importance: 3 });
  await call("PATCH", `/foreshadows/${fs.json?.id}`, { status: "resolved" });
  await call("GET", `/works/${workId}/foreshadows`);

  // --- editor AI tasks
  await call("GET", `/chapters/${ch1}/context`);
  for (const type of ["continue_paragraph", "continue_dialog", "continue_to_end", "continue_variants", "enhance_conflict", "polish_full", "polish_ooc", "inspire_openings", "inspire_event", "inspire_villain", "inspire_supporting", "inspire_punchline", "inspire_twist", "stuck_suggestions"]) {
    const r = await call("POST", `/works/${workId}/ai-tasks`, { type, chapterId: ch1, cursorOffset: 40, length: "short", selection: type.startsWith("enhance") || type.startsWith("polish") ? { from: 0, to: 40 } : undefined }, [200, 201], `ai-task ${type}`);
    if (r.json?.taskId) await expectTaskOk(r.json.taskId, type);
  }
  await call("POST", `/works/${workId}/ai-tasks`, { type: "bubble_rewrite", chapterId: ch1, selection: { from: 0, to: 20 } }, 400, "bubble_rewrite w/o hint 400");
  const br = await call("POST", `/works/${workId}/ai-tasks`, { type: "bubble_rewrite", chapterId: ch1, selection: { from: 0, to: 20 }, hint: "改成第一人称" });
  if (br.json?.taskId) await expectTaskOk(br.json.taskId, "bubble_rewrite");
  // cancel
  const cr = await call("POST", `/works/${workId}/ai-tasks`, { type: "continue_to_end", chapterId: ch1 });
  if (cr.json?.taskId) { await call("DELETE", `/ai-tasks/${cr.json.taskId}`); const t = await waitTask(cr.json.taskId); check(["cancelled", "succeeded"].includes(t.status), "cancel terminal " + t.status); }

  // --- chapter-level tasks
  for (const [p, l] of [["summarize", "summary"], ["digest", "digest"], ["extract-hooks", "hooks"], ["suggest-scenes", "scenes"], ["check", "check"]]) {
    const r = await call("POST", `/chapters/${ch1}/${p}`, {}, [200, 201], `chapter ${p}`);
    if (r.json?.taskId && !r.json.skipped && r.json.taskId !== "(cached)") await expectTaskOk(r.json.taskId, l);
  }
  await call("PATCH", `/chapters/${ch1}/summary`, { summary: "手改的摘要内容，用于测试" });
  await call("PATCH", `/chapters/${ch1}/digest`, { digest: null });
  const cd = await call("GET", `/chapters/${ch1}`);
  check(cd.json?.summaryState === "manual", "summaryState manual got " + cd.json?.summaryState);

  // --- analyze
  const an = await call("POST", `/works/${workId}/analyze`, {});
  const anId = an.json?.taskId ?? an.json?.parentTaskId; check(!!anId, "analyze returns task id " + JSON.stringify(an.json)); if (anId) await expectTaskOk(anId, "analyze_full");
  const rep = await call("GET", `/works/${workId}/reports/latest`);
  if (rep.json?.id) await call("GET", `/works/${workId}/reports/${rep.json.id}`);
  const iss = await call("GET", `/works/${workId}/issues?resolved=false`);
  const issItems = iss.json?.items ?? iss.json ?? [];
  check(issItems.length > 0, "analyze produced issues (mock should yield at least one)");
  if (issItems[0]) await call("PATCH", `/issues/${issItems[0].id}`, { resolved: true });

  // --- tools (sync)
  await call("POST", "/tools/inspire_seeds", { genre: "武侠", count: 3 });
  const cs = await call("POST", "/tools/core_suggest", { oneLiner: "一个只能在雨天开门的旧书店，书会自己回到架上" });
  check(["desire", "obstacle", "flaw", "conflict", "cost", "genre", "style"].every((k) => typeof cs.json?.output?.[k] === "string"), "core_suggest returns five fields + genre/style");
  await call("POST", "/tools/core_suggest", { oneLiner: "短" }, 400, "core_suggest too short 400");
  const dash = await call("GET", "/dashboard");
  check(dash.json && "continueWriting" in dash.json, "dashboard has continueWriting");
  await call("POST", "/tools/outline_gen", { workId, volumeCount: 1, chaptersPerVolume: 3 });
  await call("POST", "/tools/world_batch", { genre: "武侠", count: 4 });
  await call("POST", "/tools/character_batch", { genre: "武侠", composition: [{ roleType: "hero", count: 1 }, { roleType: "villain", count: 1 }] });
  await call("POST", "/tools/character_batch", { composition: { hero: 1 } }, 400, "character_batch bad composition 400");
  await call("POST", "/tools/inspire_seeds", { keywords: "江湖,复仇", count: 3 }, [200, 201], "inspire_seeds string keywords");

  // --- exports
  for (const format of ["txt", "markdown", "epub", "pdf", "report_pdf"]) {
    const r = await call("POST", `/works/${workId}/exports`, { format }, [200, 201], `export ${format}`);
    const id = r.json?.taskId;
    if (!id) continue;
    let st;
    for (let i = 0; i < 60; i++) { st = (await call("GET", `/exports/${id}`)).json; if (["succeeded", "failed"].includes(st?.status)) break; await sleep(500); }
    check(st?.status === "succeeded", `export ${format} ${st?.status} ${st?.errorCode ?? ""}`);
    if (st?.status === "succeeded") { const d = await fetch(`${B}/exports/${id}/download`); check(d.status === 200 && (await d.arrayBuffer()).byteLength > 100, `download ${format}`); }
  }
  await call("GET", `/works/${workId}/exports`);
  const volExp = await call("POST", `/works/${workId}/exports`, { format: "txt", scope: "volume", scopeId: volId });
  // --- notifications / settings / quota
  const n = await call("GET", "/notifications?limit=5");
  if (n.json?.items?.[0]) await call("POST", `/notifications/${n.json.items[0].id}/read`, {});
  await call("POST", "/notifications/read-all", {});
  const s = await call("GET", "/settings");
  await call("PATCH", "/settings", { autoSaveInterval: 3 });
  await call("PATCH", "/settings", { autoSaveInterval: 999 }, 400, "settings range 400");
  await call("GET", "/quota/usage");

  // --- L1
  await call("GET", "/users/me/ai-tasks/stats");
  const hist = await call("GET", "/users/me/ai-tasks?limit=5");
  if (hist.json?.nextCursor) await call("GET", `/users/me/ai-tasks?limit=5&cursor=${encodeURIComponent(hist.json.nextCursor)}`, undefined, 200, "ai-history page 2");
  const leaf = hist.json?.items?.find((x) => !x.isParent && x.type?.startsWith("inspire"));
  if (leaf) { await call("GET", `/users/me/ai-tasks/${leaf.id}`); const rr = await call("POST", `/ai-tasks/${leaf.id}/rerun`, {}); if (rr.json?.taskId) await expectTaskOk(rr.json.taskId, "rerun"); await call("POST", `/ai-tasks/${leaf.id}/hide`, {}); }
  for (const p of ["overview", "timeseries?metric=words&period=day", "timeseries?metric=cost&period=week", "heatmap", "by-work", "ai-breakdown"]) await call("GET", `/users/me/stats/${p}`);
  const xc = await call("GET", `/users/me/characters?limit=20`);
  const xcIds = (xc.json?.items ?? []).slice(0, 2).map((x) => x.id).join(",");
  if (xcIds) await call("GET", `/users/me/characters/compare?ids=${xcIds}`);
  await call("POST", `/characters/${charId}/clone`, { targetWorkId: work2, includeRelations: true });
  const xw = await call("GET", "/users/me/world-entries?limit=20");
  const tpl = await call("POST", "/world-templates", { name: "测试模板", category: "power", entryIds: [we.json?.id] });
  await call("GET", "/world-templates");
  await call("PATCH", `/world-templates/${tpl.json?.id}`, { name: "改名模板" });
  await call("POST", `/world-templates/${tpl.json?.id}/apply`, { targetWorkId: work2 });
  await call("DELETE", `/world-templates/${tpl.json?.id}`);
  const ins = await call("POST", "/inspirations", { kind: "event", title: "夜雨", content: "一场夜雨", workId });
  await call("GET", "/inspirations?status=unused&q=" + encodeURIComponent("夜"));
  await call("PATCH", `/inspirations/${ins.json?.id}`, { pinned: true });
  await call("POST", `/inspirations/${ins.json?.id}/mark-used`, { chapterId: ch1 });
  await call("DELETE", `/inspirations/${ins.json?.id}`);
  const mat = await call("POST", "/materials", { kind: "scene", title: "荒寺", content: "残破经幡" });
  await call("GET", "/materials?q=%25");
  await call("PATCH", `/materials/${mat.json?.id}`, { pinned: true });
  await call("DELETE", `/materials/${mat.json?.id}`);
  await call("GET", "/search?q=" + encodeURIComponent("燕未央"));
  await call("GET", "/search?q=");
  const bk = await fetch(`${B}/backup/export`); check(bk.status === 200, "backup export " + bk.status);

  // --- 导入旧稿 + 改动影响
  const imp = await call("POST", "/works/import-manuscript", { title: "冒烟旧稿", chapters: [
    { volume: "第一卷", title: "第一章 雨夜", paragraphs: ["老周数了一遍。", "一共十六具。"] },
    { volume: "第一卷", title: "第二章 对账", paragraphs: ["他想起老周说的十六具。"] },
    { volume: "第二卷", title: "第三章 天亮", paragraphs: ["天亮了。"] },
  ] });
  const impWork = imp.json?.workId;
  check(imp.json?.chapterCount === 3 && imp.json?.volumeCount === 2, "import counts " + JSON.stringify(imp.json));
  await call("POST", "/works/import-manuscript", { title: "空", chapters: [{ volume: "", title: "一", paragraphs: ["  "] }] }, 400, "import blank rejected");
  const impCh = (await call("GET", `/works/${impWork}/chapters`)).json?.chapters ?? [];
  check(impCh.length === 3 && impCh.every((c) => c.wordCount > 0), "import chapters");
  const impParas = await call("GET", `/chapters/${impCh[0]?.id}/paragraphs`);
  check(impParas.json?.paragraphs?.[1] === "一共十六具。", "import paragraphs");
  await call("POST", `/works/${impWork}/impact`, { ask: "短" }, 400, "impact ask too short");
  await call("POST", `/works/${impWork}/impact`, { ask: "老周没有数尸体", chapterId: impCh[0]?.id, paragraphs: [9] }, 400, "impact bad paragraph");
  await call("POST", `/works/${impWork}/impact`, { ask: "老周没有数尸体", chapterId: ch1 }, 404, "impact chapter of another work");
  const ir = await call("POST", `/works/${impWork}/impact`, { ask: "老周没有数出十六具", chapterId: impCh[0]?.id, paragraphs: [0, 1] });
  await expectTaskOk(ir.json?.id, "impact_analysis");
  const ird = (await call("GET", `/impact/${ir.json?.id}`)).json;
  check(ird?.output?.chapterCount === 3 && ird?.output?.failedChapters?.length === 0, "impact output");
  // mock 对每章都报第一段；第一章报的正是被改的那段，应当被去掉
  check(ird?.output?.items?.length === 2 && ird?.directCount === 2, "impact items " + ird?.output?.items?.length);
  const fbs = await Promise.all((ird?.output?.items ?? []).map((i, k) => call("PATCH", `/impact/${ir.json.id}/feedback`, { itemId: i.id, verdict: k ? "no" : "yes" })));
  check(fbs.length === 2, "impact feedback");
  await call("PATCH", `/impact/${ir.json?.id}/feedback`, { missed: "第二章" });
  await call("PATCH", `/impact/${ir.json?.id}/feedback`, { itemId: "nope", verdict: "yes" }, 400, "impact feedback unknown item");
  const irl = (await call("GET", `/works/${impWork}/impact`)).json;
  const fin = (await call("GET", `/impact/${ir.json?.id}`)).json?.output?.feedback;
  check(irl?.length === 1 && Object.keys(fin?.verdicts ?? {}).length === 2 && fin?.missed === "第二章", "impact feedback persisted " + JSON.stringify(fin));
  await call("GET", "/impact/t_nope", undefined, 404, "impact 404");
  await call("DELETE", `/works/${impWork}`);
  await call("DELETE", `/works/${impWork}?hard=true`, undefined, [200], "purge imported work");

  // --- auth in single mode
  await call("POST", "/auth/register", { email: "a@b.c", password: "x" }, [503, 400], "register in single mode");
  await call("GET", "/auth/oauth/google", undefined, [302, 200, 503, 400, 404], "oauth in single");

  // --- delete & restore work
  await call("DELETE", `/works/${work2}`);
  await call("GET", "/trash/works");
  await call("POST", `/works/${work2}/restore`, {});
  await call("DELETE", `/works/${work2}`);
  await call("DELETE", `/works/${workId}`);
  // 清理：先删这两部作品名下的灵感（否则永久删作品后会变成全局条目），再永久删除
  for (const w of [workId, work2]) {
    const li = await call("GET", `/inspirations?workId=${w}&limit=100`);
    for (const it of li.json?.items ?? []) await call("DELETE", `/inspirations/${it.id}`);
    await call("DELETE", `/works/${w}?hard=true`, undefined, [200], "purge work");
  }

  console.log(JSON.stringify({ workId, work2, passes, fails: fails.length }, null, 1));
  for (const f of fails) console.log("FAIL", f);
  process.exitCode = fails.length ? 1 : 0;
})().catch((e) => { console.error("CRASH", e); for (const f of fails) console.log("FAIL", f); process.exitCode = 2; });
