# A3 · 写作页右栏 RightPanel 交互审计

> 审计范围（读全）：
> - `ai-novel-studio/src/components/RightPanel.tsx`（2392 行，sha256 `b4519a1e…`，审计时快照）
> - 交叉验证：`ai-novel-studio/src/lib/api.ts`(772) · `ai-novel-studio/src/lib/ai-task-wait.ts`(33) ·
>   `ai-novel-studio/src/app/(work)/write/WriteShell.tsx`(802) · `ai-novel-studio/src/components/Editor.tsx`(goal 区段) ·
>   `ai-novel-studio/src/components/ui/scroll-area.tsx`
> - 后端：`apps/api/src/modules/ai-tasks/{context-builder.service,editor-tasks.controller,sse.controller,enqueue-chapter-task,enqueue-chapter-check,enqueue-analyze-full}.ts` ·
>   `apps/api/src/modules/chapters/{chapters.controller,chapters.service,dto}.ts` ·
>   `apps/api/src/modules/issues/{issues.controller,issues.service,reports.service}.ts` ·
>   `apps/api/src/modules/{characters,world-entries,foreshadows,inspirations}/**` · `apps/api/src/main.ts`
> - Worker：`apps/worker/src/services/{analyze-orchestrator,progress-publisher,ai-task.service}.ts` ·
>   `apps/worker/src/processors/ai-task.processor.ts` · `apps/worker/src/prompts/chapter-builders.ts`
> - 共享类型：`packages/shared/src/{api-types,ai-task-types,analysis-types}.ts`
>
> 交互点清单：共 72 个（按钮/可点元素 38 · 输入控件 2 · 跳转 Link 7 ·
> 隐式（轮询 / SSE / 数据加载 effect / 定时器）11 · 只读展示与"本该可交互却不是"14）
>
> **注意**：审计过程中该文件在 01:49 被外部修改过一次（`pollUntilDone` 被抽成公共
> `@/lib/ai-task-wait#waitForTask`）。本报告全部行号基于修改后的当前版本（2392 行）。

## 摘要

上一轮「右栏几乎无法使用」的核心结论——动作层缺失——确实已经被 B2 批次补齐了：人物卡三按钮、设定卡「插入引用」、
两个灰禁导航按钮、上下文 Tab 的「查看全部 / 章节定位 / 回收」、AI 工具 Tab 的「生成梗概 / 提取伏笔」全部接了真接口，
禁忌 segment 也从「置顶」改了回来。**这一层验收通过。**

但补上来的动作层普遍只做了"happy path"：这一轮找到的问题几乎全部集中在**失败路径与真实性**上。
最要命的三条是：①「设为本章目标」直接绕过 `WriteShell` 改章节，导致编辑器持有的 `version` 失配，
用户接着打字就会撞上"其它会话已修改"冲突弹窗，选错按钮就丢正文；②「全文体检」等的是父任务通道，
但 `waitForTask` 不校验事件里的 `taskId`，第一个子任务完成就被唤醒，于是 5 秒后就宣布"全文体检完成"
并刷出**上一次的旧报告**；③`waitForTask` 的返回值（`succeeded/failed/timeout`）在 4 个调用点全部被丢弃，
任务失败和超时一律显示成功文案。

另外「本章相关」这个语义在三个 Tab 里只有上下文 Tab 是诚实的：人物 Tab 和设定 Tab 都直接消费
`ctx.characters` / `ctx.worldRules` 而无视 `charactersFallback`，把兜底的主角/置顶规则打上"本章"标签。

| 级别 | 数量 |
| --- | --- |
| P0 | 1 |
| P1 | 7 |
| P2 | 12 |
| P3 | 15 |

---

## 缺陷清单

### [P0-1] 「设为本章目标」绕过 WriteShell 直接改章节：覆盖已有 goal + 让编辑器 version 失配，后续自动保存必冲突

- **位置**：`ai-novel-studio/src/components/RightPanel.tsx:1663-1677`（`applySummaryToGoal`）、
  按钮 `:1834-1844`；受害方 `ai-novel-studio/src/app/(work)/write/WriteShell.tsx:178`(`detailRef`)、
  `:186-259`(`flushSave`)、`:235-242`(冲突分支)、`:761-801`(`ConflictDialog`)
- **交互点**：AI 工具 Tab →「生成本章梗概」→ 结果卡点「设为本章目标」
- **维度**：D1 设计 / D3 逻辑 / D4 数据流
- **现象**：

```1663:1677:ai-novel-studio/src/components/RightPanel.tsx
  const applySummaryToGoal = async () => {
    if (!activeChapterId || !summaryResult) return;
    setSummaryResult({ ...summaryResult, applying: true });
    try {
      const detail = await apiChapters.detail(activeChapterId);
      await apiChapters.update(activeChapterId, {
        version: detail.version,
        goal: summaryResult.text,
      });
```

  RightPanel 自己取 `version` 自己 PATCH，`WriteShell` 完全不知情。后端 `chapters.service.update`
  在 CAS 成功后 `version: { increment: 1 }`（`apps/api/src/modules/chapters/chapters.service.ts:209`、`:267-284`），
  于是服务端版本变成 N+1，而 `WriteShell.detailRef.current.version` 仍是 N。
  三个连带后果：
  1. **已有 goal 被静默覆盖**。面板不显示当前 goal，也没有二次确认/预览/撤销，用户手写的「本章目标」直接没了。
     （需求 A.1.3 原文就是"覆盖 goal（二次确认）"，二次确认这一半没做。）
  2. **编辑器头部不刷新**。`Editor` 读的是 `chapter.goal`（`Editor.tsx:743`、`:809`），
     `WriteShell` 只在 `activeChapterId` 变化时重拉 detail（`WriteShell.tsx:153-171`），
     所以点完之后标题栏还显示旧目标（或仍显示"添加本章目标"）。
  3. **下一次正文自动保存必 409**。`flushSave` 用陈旧的 `current.version` PATCH → 后端抛
     `CHAPTER_VERSION_CONFLICT` → 弹出 `ConflictDialog`，文案是"其它会话已经修改了这一章"。
     用户明明是自己在右栏点的按钮，却被告知是"其它会话"；若选择「放弃我的修改 · 拉取远端」，
     `handleResolveConflict("discard")`（`WriteShell.tsx:541-550`）会重拉远端并 `docEpoch+1` 强制重置编辑器，
     **上次成功保存之后敲的正文全部丢失**。
- **影响**：一次点击同时造成"用户手写目标被覆盖"（必然）与"正文可能丢失"（大概率触发冲突弹窗，二选一里有一半会丢）。
  同一路径下 `handleRefreshSummary`（`WriteShell.tsx:521-536`）已经示范了正确做法（只合并字段 + 保留引用），
  但 RightPanel 没有走这条管道。
- **证据**：`chapters.service.ts:198-206`(先比对 version)、`:267-284`(CAS + 抛 409)；
  `WriteShell.tsx:204-233`(保存时用 `current.version`) 与 `:664-673`(RightPanel 只拿到 `onInsertText`，
  没有任何"章节已被我改过"的回调)。
- **建议**：把"改章节"统一收口到 `WriteShell`。给 RightPanel 加一个 `onApplyGoal?: (goal: string) => Promise<void>` prop，
  内部直接复用已有的 `handleSaveGoal`（它会 flush pending、用最新 baseline、回写 `detailRef` + `setActiveDetail` + `setChapters`）。
  同时在按钮上加"当前目标：xxx，将被替换"的确认（已有 goal 时才弹）。

---

### [P1-1] 「全文体检」被第一个子任务的完成事件提前唤醒，5 秒后就宣布完成并刷出旧报告

- **位置**：`RightPanel.tsx:1596-1616`（`runAnalyzeFull`）→ `ai-novel-studio/src/lib/ai-task-wait.ts:27-29`
- **交互点**：AI 工具 Tab →「全文体检」
- **维度**：D2 反馈 / D3 逻辑 / D5 数据真实性
- **现象**：`waitForTask` 只按事件名监听，从不校验事件负载里的 `taskId`：

```27:29:ai-novel-studio/src/lib/ai-task-wait.ts
    es.addEventListener("task_succeeded", () => finish("succeeded"));
    es.addEventListener("task_failed", () => finish("failed"));
    es.addEventListener("task_cancelled", () => finish("cancelled"));
```

  而 `analyze_full` 的所有子任务都会把自己的 `task_succeeded`（带**子任务** id）转发到**父任务通道**：

```441:446:apps/worker/src/services/analyze-orchestrator.ts
    await progressPublisher.publishToParent(parentTaskId, {
      type: "task_succeeded",
      taskId,
      taskType: type,
      output: r.output,
    });
```

  服务端 SSE 只在 `env.event.taskId === taskId`（父）时才关流（`apps/api/src/modules/ai-tasks/sse.controller.ts:222-228`），
  所有子事件都会原样推给浏览器。于是第一个 `chapter_digest` / `chapter_check` 子任务（约 5-8s）一完成，
  前端就 `finish("succeeded")` → `setBusyMsg("全文体检完成")` → `reload()`。
- **影响**：编排真实耗时 30-60s，前端 5 秒就报"完成"，`reload()` 拿到的 `reports/latest` 还是**上一次**的报告
  （或首次体检时是 `null`，报告卡干脆不出现）。用户看到的分数、issues 全是旧的，且面板此后不会再刷新。
  再点一次「全文体检」也没用——`enqueueAnalyzeFull` 检测到 running 会返回 `skipped:true`（见 P2-2），
  前端于是显示"最近已有体检报告（5 分钟内）"，形成"点了没反应"的死循环。
- **证据**：`analyze-orchestrator.ts:417-421`(子任务 started 也转发)、`:441-446`；`sse.controller.ts:218-233`；
  `enqueue-analyze-full.ts:36-47`。
- **建议**：`waitForTask` 增加 `expectTaskId` 校验——`JSON.parse(ev.data).taskId === taskId` 才 finish；
  子事件可用于驱动进度显示（`parent_progress` 已带 `completedChildren/totalChildren`，正好可以做进度条）。

### [P1-2] `waitForTask` 的返回值在 4 个调用点全部被丢弃：失败 / 超时一律显示成功文案

- **位置**：`RightPanel.tsx:1584`、`:1606`、`:1643`、`:1697`
- **交互点**：「本章体检」/「全文体检」/「生成本章梗概」/「提取本章伏笔」
- **维度**：D2 反馈
- **现象**：helper 明明返回 `"succeeded" | "failed" | "cancelled" | "timeout"`
  （`ai-task-wait.ts:8-11`），4 处调用都写成 `await waitForTask(...)` 后无条件走成功分支：

```1583:1586:ai-novel-studio/src/components/RightPanel.tsx
        // 简化 MVP：等 8s 再 reload；后续可接 SSE
        await waitForTask(r.taskId, 30);
        setBusyMsg("本章体检完成");
```

  worker 在任何异常路径都会 `markFailed` + publish `task_failed`（`ai-task.processor.ts:528-533`、`:859-864`），
  这个事件被 helper 收下后同样 resolve，于是：
  - chapter_check 失败 → 显示"本章体检完成"，issues 列表一条没变；
  - chapter_summary 失败 → 走到 `apiChapters.detail`，若章节**以前**生成过 summary，
    `detail.summary` 非空 → 弹出**旧摘要**并写"梗概已生成"，用户还能把它一键设成本章目标（叠加 P0-1）；
  - extract_hooks 失败/超时 → `apiAiHistory.detail` 拿到 `output=null` → `hooks=[]` →
    报错文案是"未识别到伏笔候选"，把"任务挂了"说成"这章没有伏笔"。
- **影响**：AI 任务的失败率不低（LLM 超时 / schema 重试仍失败 / 配额 403），但用户界面上永远只有"完成"。
  失败被系统性吞掉。
- **证据**：`ai-task-wait.ts:17-29`；`ai-task.processor.ts:519-535`(chapter 分支 succeeded/failed 都 publish)；
  `RightPanel.tsx:1648-1654`(读 detail.summary 不区分是否本次生成)、`:1698-1704`。
- **建议**：`const r = await waitForTask(...)`，按 `failed` → 读 `apiAiHistory.detail(taskId).error` 展示后端
  `errorCode/message`；`timeout` → "任务仍在后台运行，稍后刷新查看"；只有 `succeeded` 才说完成。

### [P1-3] 「勾选项加入伏笔库」串行创建、中途失败即中断且不标记已成功项，重试会产生重复伏笔

- **位置**：`RightPanel.tsx:1718-1743`（`saveHooks`）
- **交互点**：AI 工具 Tab →「提取本章伏笔」→ 勾选 →「勾选项加入伏笔库」
- **维度**：D2 反馈 / D3 逻辑 / D4 数据流
- **现象**：

```1723:1737:ai-novel-studio/src/components/RightPanel.tsx
      for (const h of picked) {
        await apiForeshadows.create(workId, { ... });
      }
      setHookCandidates((cur) =>
        cur ? cur.map((h) => (h.checked ? { ...h, saved: true } : h)) : cur,
      );
```

  `saved: true` 的标记在整个循环**之后**才统一打。若第 3 条因为校验/网络失败，
  前 2 条已经落库，但 `catch` 直接跳出，3 条都保持 `saved:false`；按钮回到可用状态，
  用户再点一次 → 前 2 条**再建一遍**。
  失败也确有可能：后端 `CreateForeshadowDto.title` 是 `@MaxLength(80)`
  （`apps/api/src/modules/foreshadows/dto.ts:14`），虽然 `ExtractHooksSchema` 限制 title ≤30
  （`apps/worker/src/prompts/chapter-builders.ts:198`）留了余量，但 `plantedAt` 是 `@MaxLength(60)`、
  网络抖动/配额都会触发同一路径。
- **影响**：伏笔库出现重复条目，且这些重复会进入 ContextBuilder 的「未回收伏笔」（cap 8）挤占上下文预算，
  进而污染 AI 续写 prompt。
- **证据**：`foreshadows/dto.ts:13-21`；`context-builder.service.ts:236-246`(伏笔 take 8)。
- **建议**：改成逐条 `try/catch` + 逐条 `setHookCandidates` 打 `saved`，
  最后汇总"成功 N 条 / 失败 M 条（原因）"；失败项保持可勾选、成功项 disabled。

### [P1-4] 人物 Tab / 设定 Tab 无视 `charactersFallback`，把兜底数据当成"本章相关"

- **位置**：`RightPanel.tsx:788-804`（人物 Tab 取 in-chapter 集合）、`:1197-1213`（设定 Tab 同款）、
  卡片上的「本章」chip `:987-991`
- **交互点**：人物 Tab 默认筛选「本章相关」/ 设定 Tab 默认 segment「本章相关」
- **维度**：D5 数据真实性 / D1 设计一致性
- **现象**：两个 Tab 都直接 `new Set(ctx.characters.map(c => c.id))` / `new Set(ctx.worldRules.map(r => r.id))`，
  但后端在本章没有识别到任何出场角色时会**兜底返回 hero/heroine/villain**：

```171:188:apps/api/src/modules/ai-tasks/context-builder.service.ts
    // 兜底：本章没识别到出场角色 → 返回作品内 hero/heroine/villain（最多 3 个）
    const fallbackChars = await this.prisma.character.findMany({ ... take: 3 ... });
    return { items: fallbackChars, fallback: true };
```

  世界规则同理，链接为空时回落到 `pinned` 规则（`context-builder.service.ts:204-209`），而且
  `WriteContextDTO` **根本没有给 worldRules 提供 fallback 标志**（`packages/shared/src/ai-task-types.ts:461-465`），
  设定 Tab 连"想判断"都做不到。
  上下文 Tab 是唯一处理正确的地方（`RightPanel.tsx:269` 改标题为"主要人物" + `:272-276` 加说明）。
- **影响**：同一个章节，上下文 Tab 老实说"本章正文未识别到出场角色，以下为作品主要角色"，
  人物 Tab 却给这三个人打上蓝色「本章」chip，并把它们作为「本章相关」筛选结果——两个 Tab 自相矛盾，
  后者是明确的假信息。设定 Tab 把全书置顶规则说成"本章相关"，问题相同。
- **证据**：`context-builder.service.ts:137-189`、`:191-210`；`ai-task-types.ts:455-465`(只有 `charactersFallback`，
  没有 `worldRulesFallback`)。
- **建议**：人物 Tab 消费 `ctx.charactersFallback`——为 true 时把 chip 名和筛选项从"本章"改成"主要角色"
  并加同款说明；设定 Tab 需要后端补一个 `worldRulesFallback?: boolean`（改动极小，`loadWorldRules`
  已经知道自己走没走兜底分支）。

### [P1-5] 「查一致性」并不触发任何检查，从未体检过的作品也会返回"✓ 未发现问题"

- **位置**：`RightPanel.tsx:943-958`（`runCheck`）、结果渲染 `:1080-1110`
- **交互点**：人物 Tab → 展开角色卡 →「查一致性」
- **维度**：D1 设计 / D5 数据真实性
- **现象**：按钮名叫"查一致性"、loading 文案是"检查中…"，但实现只是拉一次**已有的** issues 列表再客户端过滤：

```946:954:ai-novel-studio/src/components/RightPanel.tsx
      const all = await apiIssues.listByWork(workId, {
        scope: "character",
        resolved: false,
      });
      setCheckState({ kind: "done", issues: all.filter((i) => i.scopeId === character.id) });
```

  `consistency_character` 只会在 `analyze_full` 编排里产生（`analyze-orchestrator.ts:221-251`），
  没有单角色的触发入口。所以一本从未跑过全文体检的作品，点这个按钮**必定**得到
  `✓ 未发现该角色相关的未解决问题`（`:1083`）。
- **影响**：给出的是"已检查且没问题"的强肯定语义，实际是"从来没查过"。写作者据此判断角色没有 OOC 风险，
  是这个面板里最容易造成错误决策的一处。
- **证据**：`analyze-orchestrator.ts:198-251`(consistency_character 仅由父编排派生)；
  `issues.service.ts:20-45`(纯读表)。
- **建议**：两选一——(a) 改名为「查看一致性问题」，空结果文案改成"暂无记录（尚未跑过全文体检，去跑一次 →）"；
  (b) 真做检查，加后端 `POST /characters/:id/consistency-check` 复用 `consistency_character` leaf。
  最低成本是 (a)。

### [P1-6] 伏笔「回收 ✓」失败被 `catch {}` 完全吞掉，用户得不到任何反馈

- **位置**：`RightPanel.tsx:141-148`（`resolveForeshadow`）、按钮 `:383-389`
- **交互点**：上下文 Tab →「未回收伏笔」条目 hover →「回收 ✓」
- **维度**：D2 反馈
- **现象**：

```141:148:ai-novel-studio/src/components/RightPanel.tsx
  const resolveForeshadow = async (id: string) => {
    try {
      await apiForeshadows.update(id, { status: "resolved" });
      setResolvedFores((s) => new Set(s).add(id));
    } catch {
      // 静默：下次切章刷新会重新拉
    }
  };
```

  空 catch，没有 toast、没有行内错误、没有把按钮置回。按钮本身也没有 pending 态，
  失败时用户看到的现象和"没点到"完全一样，只会反复点击（每次都发一个 PATCH）。
  注释说的"下次切章刷新会重新拉"并不构成反馈——它恰好掩盖了失败。
- **影响**：伏笔状态是全书一致性检查的输入（`consistency_foreshadow` 按 gap 章数判定），
  静默失败会让用户以为已回收而实际没有。
- **证据**：`apiForeshadows.update` → `PATCH /foreshadows/:id`，
  失败路径包括 404 `FORESHADOW_NOT_FOUND` / 403 `FORBIDDEN`（`foreshadows.service.ts:81-96`）。
- **建议**：`catch` 里 `setForeError(id)`，在该行右侧显示"回收失败，重试"；点击期间把按钮换成 spinner 并 disabled。

### [P1-7] 上下文首屏加载失败后，45s 轮询会把错误清掉，面板变成永久空白且没有重试入口

- **位置**：`RightPanel.tsx:158-195`（三个 effect）、`:213-220`（error / null 渲染）
- **交互点**：上下文 Tab 首次加载失败（网络抖动 / 后端 5xx）
- **维度**：D2 反馈 / D3 状态机
- **现象**：错误只在 `refreshTick === 0` 时才写入（`:172-175`），而每个 effect 开头都无条件
  `setError(null)`（`:166`）。时间线：
  1. 首屏失败 → `error` 有值 → 显示红字（**没有任何重试按钮**）；
  2. 45s 后 `refreshTick` 变 1 → effect 重跑 → `setError(null)` → 此时 `ctx` 仍是 `null`
     → 命中 `if (!ctx) return null;`（`:220`）→ **整个 Tab 渲染成空白**；
  3. 之后每次失败都因为 `refreshTick !== 0` 而不再写 error → 永远空白，用户只能刷新整页。
- **影响**：从"看到一句错误"退化成"一片空白"，且这个退化恰好发生在用户等了 45 秒之后，
  很容易被理解为"这一章没有上下文"。
- **证据**：`RightPanel.tsx:164-178`(loading/error 都以 `refreshTick===0` 为条件)、`:220`。
- **建议**：错误状态用独立的 `lastError` 保存并附「重试」按钮（点击 `setRefreshTick(t=>t+1)`）；
  静默刷新失败时保留上一次成功的 `ctx` 并在顶部挂一个小的"同步失败"角标，而不是清空。

---

### [P2-1] 切章期间右栏继续渲染上一章的上下文，且没有任何 loading 提示

- **位置**：`RightPanel.tsx:158-182`、`:206-212`
- **交互点**：左栏切换章节
- **维度**：D3 竞态 / D5 数据真实性
- **现象**：`chapterId` 变化时不清空 `ctx`，而 loading 判据是 `loading && !ctx`（`:206`）——
  旧数据还在，条件永远为 false。于是新章加载的 300ms~2s 内，右栏完整显示**上一章**的
  "第 N 章 · 标题 / 出场人物 / 世界规则 / 前文摘要"，标题也是旧章号。
  另外这里还有一次多余请求：effect 顺序是「先 fetch(带旧 refreshTick) → 再 `setRefreshTick(0)`」
  （`:158` vs `:184-186`），当 `refreshTick > 0` 时切章会连发两次 `GET /chapters/:id/context`，
  第一次的结果被 `alive=false` 丢弃。
- **影响**：用户容易把上一章的角色/伏笔当成本章的。
- **建议**：`chapterId` 变化时 `setCtx(null)`；或把 loading 判据改成"当前 ctx 的 chapter.id !== chapterId 也算 loading"。

### [P2-2] `skipped` 语义混淆：后端用同一个字段表示"缓存命中"和"已在运行中"，前端只按前者措辞且不等结果

- **位置**：`RightPanel.tsx:1580-1587`、`:1602-1609`
- **交互点**：「本章体检」/「全文体检」
- **维度**：D2 反馈 / D4 契约
- **现象**：后端两个入队函数都有两条 `skipped: true` 分支：

```35:57:apps/api/src/modules/ai-tasks/enqueue-chapter-check.ts
  if (ch.analyzedHash && ch.analyzedHash === ch.contentHash) {
    return { taskId: "(cached)", skipped: true, cachedAt: ... };   // 内容未变
  }
  ...
  if (existing) { return { taskId: existing.id, skipped: true }; } // 已有任务在跑
```

  `enqueue-analyze-full.ts:36-63` 同理（running 在前、cachedReport 在后）。
  前端一律显示"已是最新结果（本章未修改）" / "最近已有体检报告（5 分钟内）"，
  并且**不等待**直接 `reload()`。
- **影响**：任务其实正在跑，用户被告知"没变化/有缓存"，然后看到的是旧数据；等真任务几十秒后完成也没人刷新。
  `cachedAt` / `cachedReportId` 后端都返回了，前端一个都没用。
- **建议**：后端区分 `skipped:"cached" | "running"`（或前端按 `taskId === "(cached)"` / `cachedReportId` 判定）；
  running 分支应该继续 `waitForTask(existingTaskId)`。

### [P2-3] 4 个 5-60 秒的 AI 任务全都没有取消入口，后端取消接口已经就绪

- **位置**：`RightPanel.tsx:1807`、`:1814`、`:1821`、`:1854`（4 个 `AIToolButton`）
- **交互点**：任一体检 / 生成任务运行中
- **维度**：D2 反馈
- **现象**：运行中只有 spinner + 全组 disabled（`AIToolButton:539-540`、`disabled={... || busy !== null}`），
  没有「取消」。而 `DELETE /ai-tasks/:id` 已经实现且 worker 真的会读取消标记
  （`sse.controller.ts:256-293`；`apps/worker/src/services/cancel-flag.ts`），
  `apiAiTasks.cancel` 也已在客户端导出（`lib/api.ts:325`）。
- **影响**：全文体检最长 60s（超时后还继续跑），期间整个 Tab 的 4 个按钮全禁用，用户唯一的"取消"手段是切 Tab
  （见 P2-4，代价是丢结果）。
- **建议**：`busy !== null` 时在提示条右侧加「取消」，调 `apiAiTasks.cancel(currentTaskId)`（需把 taskId 存进 state）。

### [P2-4] 切 Tab 会卸载整个 AI 工具 Tab：运行中的任务态、伏笔候选、梗概结果全部丢失且不可恢复

- **位置**：`RightPanel.tsx:92-117`（4 个 Tab 条件渲染）
- **交互点**：任务运行中或结果展示中切到「上下文/人物/设定」再切回
- **维度**：D3 状态机 / D2 反馈
- **现象**：Tab 用 `{tab === "ai" && <AIToolsTabContent/>}` 条件渲染，切走即卸载，
  `busy / busyMsg / summaryResult / hookCandidates / issues / report` 全丢。
  `waitForTask` 的 EventSource 因为闭包还活着会继续跑到终态才 `es.close()`，
  `setTimeout(() => setBusyMsg(null), 3000)` 也会泄漏一个定时器，但所有 setState 都落到已卸载的组件上。
  切回来时界面是初始态——看不出后台还有任务，用户会再点一次（然后撞上 P2-2 的 `skipped` 文案）。
- **影响**：伏笔候选（跑了 10s + 一次 LLM 费用）在切个 Tab 看一眼人物之后就没了，只能重跑。
- **建议**：把 4 个 Tab 改成 `hidden` 保活（或把 AI 任务状态提到 `RightPanel` 层/context），
  至少要把 `hookCandidates` / `summaryResult` 提升到不会被卸载的层级。

### [P2-5] 「提取本章伏笔」缺正文长度守卫，空章也会调用 LLM 并给出可入库的凭空伏笔

- **位置**：`RightPanel.tsx:1854-1859`（按钮只判 `!activeChapterId`）、后端 `chapters.service.ts:379-386`
- **交互点**：在一个刚新建、正文为空的章节点「提取本章伏笔」
- **维度**：D1 设计一致性 / D5 数据真实性
- **现象**：同一个 Service 里，`generateSummary` 明确加了 30 字守卫并返回 400：

```363:370:apps/api/src/modules/chapters/chapters.service.ts
    if ((ch?.plainText ?? "").trim().length < 30) {
      throw new BadRequestException({
        error: { code: ERROR_CODES.VALIDATION_FAILED, message: "正文不足 30 字，无需生成摘要" },
      });
    }
```

  而紧邻的 `extractHooks`（`:379-386`）只做归属校验就入队。worker 侧
  `ExtractHooksSchema` 强制 `hooks` 至少 1 条（`chapter-builders.ts:203`），
  等于**逼着 LLM 对空正文编出至少一条伏笔**。这些候选默认全部勾选（`:1706` `checked: true`），
  一路点下去就写进了伏笔库。
- **影响**：伏笔库被凭空捏造的条目污染，且伏笔会进入 ContextBuilder 注入后续所有续写 prompt。
- **建议**：后端 `extractHooks` 复用同一条 30 字（建议更高，如 200 字）守卫；
  前端按钮在正文过短时 disabled 并给 title 说明（和摘要按钮的做法保持一致）。

### [P2-6] 世界规则区块的空态文案说反了：什么都没有的时候却写"兜底显示置顶规则"

- **位置**：`RightPanel.tsx:323-326`
- **交互点**：上下文 Tab 浏览「世界规则」
- **维度**：D5 数据反馈 / D2 文案
- **现象**：

```323:326:ai-novel-studio/src/components/RightPanel.tsx
          {ctx.worldRules.length === 0 ? (
            <div className="text-[12.5px] text-text-mute">
              本章未涉及世界规则（兜底显示置顶规则）
            </div>
```

  后端 `loadWorldRules` 的兜底逻辑是"没有章节关联 → 返回 pinned 规则"
  （`context-builder.service.ts:201-209`）。也就是说：
  - 列表**非空**时，很可能正是兜底结果——此时**没有**任何提示；
  - 列表**为空**意味着"既没有关联也没有置顶规则"——此时却显示"兜底显示置顶规则"，而下面什么也没有。
  提示挂反了分支。
- **建议**：兜底提示应该跟着"非空且是兜底"渲染（需要 P1-4 里说的 `worldRulesFallback` 标志）；
  真空态改成"本章未涉及世界规则，去世界观补一条 →"。

### [P2-7] 灵感库区块的徽标与"N 条未用"只统计前 10 条，后端已返回 `total` 却没用；也没有"查看全部"

- **位置**：`RightPanel.tsx:568-591`（`limit: 10`）、`:613`（`badge={String(items.length)}`）、`:625`
- **交互点**：上下文 Tab →「灵感库」区块
- **维度**：D5 数据真实性 / D4 分页
- **现象**：`apiInspirations.list({ workId, limit: 10 })` 固定取 10 条，徽标直接用 `items.length`。
  后端 `InspirationListResponse` 是带 `total` 的（`inspirations.service.ts:79-106`、
  `packages/shared/src/api-types.ts:940-944`），前端丢弃了。
  该区块也没有跳 `/inspire` 的入口（同一 Tab 的「世界规则」「写作数据」都有「查看全部 →」）。
- **影响**：有 50 条灵感的作品，徽标恒显示 10、文案恒显示"≤10 条未用灵感"，数字是错的；
  第 11 条之后的灵感在写作页永远够不到。
- **建议**：徽标用 `r.total`，列表保留 10 条并在末尾加「查看全部 N 条 →」跳 `/inspire?work=`。

### [P2-8] 未选中章节时，「本章」范围提示仍称"仅显示本章相关"，实际返回的是全书 issues

- **位置**：`RightPanel.tsx:1544`（默认 `chapterFilter = true`）、`:1552-1555`、`:2003-2023`
- **交互点**：打开一个还没有任何章节的作品 → AI 工具 Tab
- **维度**：D5 数据反馈 / D3 边界
- **现象**：`chapterId: chapterFilter && activeChapterId ? activeChapterId : undefined`——
  `activeChapterId` 为空时参数被省略，后端返回全书 issues（`issues.service.ts:32-38`），
  但提示条依然渲染"仅显示「本章」相关（全书共 N 条，查看全部）"。「本章」按钮虽然 disabled，
  却仍是选中态（`aria-selected={chapterFilter}` 为 true）。
- **建议**：`activeChapterId` 为空时把 `chapterFilter` 强制视为 false，提示条文案随之切换。

### [P2-9] 设定详情抽屉不支持 Esc 关闭，没有 dialog 语义/焦点管理，背景可滚动

- **位置**：`RightPanel.tsx:1391-1457`（`SettingDrawer`）
- **交互点**：设定 Tab → 卡片「查看」→ 480px 抽屉
- **维度**：D1 可达性 / D2 反馈
- **现象**：只有遮罩点击（`:1401`）和右上「×」（`:1415-1421`）两种关闭方式。
  没有 `onKeyDown`/全局 Esc 监听，没有 `role="dialog"` / `aria-modal`，
  打开时不移动焦点也不 trap，关闭后不还原焦点，`document.body` 不锁滚动（滚轮会滚穿到右栏）。
  项目内 `ShortcutsDialog`/`AboutDialog` 等弹层是有 Esc 的，这里不一致。
- **建议**：加 `useEffect` 监听 `keydown === "Escape"`；补 `role="dialog" aria-modal="true" aria-label={entry.title}`；
  打开时给抽屉容器 `tabIndex={-1}` 并 focus。

### [P2-10] 三个 Tab 各自独立请求 `/chapters/:id/context`，切 Tab 即重发，且后端可能顺带触发一次写库

- **位置**：`RightPanel.tsx:167`（上下文）、`:794`（人物）、`:1203`（设定）
- **交互点**：在「上下文 / 人物 / 设定」之间切换
- **维度**：D4 数据流（单一事实来源）
- **现象**：同一份 `WriteContextDTO` 在三处各拉一次，没有任何缓存或提升；因为 Tab 是条件渲染，
  每次切换都会重新 mount 并重新请求。而这个接口在服务端并不便宜——除了 5 个并行查询，
  还可能触发存量章节的惰性回填**写库**：

```64:76:apps/api/src/modules/ai-tasks/context-builder.service.ts
    if (plain.length > 30) {
      const linked = await this.prisma.characterAppearance.count({ where: { chapterId } });
      if (linked === 0) {
        await refreshChapterLinks(this.prisma, chapter.workId, chapterId, plain).catch(() => {});
      }
    }
```

  叠加上下文 Tab 的 45s 轮询和 P2-1 的重复请求，一个正常写作 session 会打出可观的重复调用。
- **建议**：把 context 提到 `RightPanel` 层用一份 state（或一个轻量 SWR/缓存 hook）供三个 Tab 共享。

### [P2-11] 设定 Tab 的「时间线」segment 只是 `category === "history"` 过滤，没有任何时间轴形态

- **位置**：`RightPanel.tsx:1162`（segment 定义）、`:1222`（实现）
- **交互点**：设定 Tab → segment「时间线」
- **维度**：D1 设计 / D2 文案
- **现象**：`if (seg === "history") return items.filter((e) => e.category === "history");`——
  渲染的仍是和「全部」完全一样的普通卡片，没有年代轴、没有排序、没有事件/涉及人物字段
  （`WorldEntrySummary` 也确实没有时间字段，`api-types.ts:505-517`）。
  上一轮审计已判 ⚠️，B2 批次修了同 Tab 的"置顶→禁忌"，**这一项没有动**。
- **影响**：四个 segment 里有一个名不副实，用户点进去以为坏了。
- **建议**：短期把标签改成「历史」（和 `WORLD_LABEL.history` 一致，零成本消除误导）；
  要做真时间线需要先给 `WorldEntry` 加年代字段。

### [P2-12] AI 工具 Tab 的 `reload()` 没有竞态守卫，快速切换范围/章节时慢响应会覆盖快响应

- **位置**：`RightPanel.tsx:1546-1571`
- **交互点**：快速点「本章 ↔ 全部」，或在 Tab 打开时快速切章
- **维度**：D3 竞态
- **现象**：`reload` 是唯一一个没有 `alive` 守卫的数据加载函数（其余 5 个 effect 都有，见"做得好的地方"）：

```1550:1559:ai-novel-studio/src/components/RightPanel.tsx
      const [iss, rpt] = await Promise.all([ ... ]);
      setIssues(iss);
      setReport(rpt);
```

  `useEffect(() => { void reload(); }, [reload])` 在 `workId/activeChapterId/chapterFilter` 任一变化时重跑，
  但不取消上一次。两次请求返回顺序反了，列表就会停在旧筛选的结果上，而按钮高亮是新筛选——
  用户看到"选了全部却只有本章的几条"。
- **建议**：`reload` 内维护 `reqSeqRef`，只在序号最新时 setState；或在 effect 里用 `let alive` 包一层。

---

### P3（打磨项）

| # | 位置 | 问题 |
| --- | --- | --- |
| P3-1 | `RightPanel.tsx:5`、`:1459-1527`、`:2167-2227`、`:2297-2391` | 大量死代码：`useRouter` 导入未用；`AITaskType/AITaskStatus/AITaskMeta/AIHistoryItem/RunningTask/aiTasks` 与 `AITaskRow/AIHistoryRow/Stat/ProgressRing/Chart` 五个组件零引用，占全文件约 230 行。其中 `Chart` 还硬编码着 `6K/4K/2K`、`1/10/20/30/40章` 的假坐标轴，是上一版 mock 的残留 |
| P3-2 | `:256` | `<span className="text-brand">/compose</span>` 用品牌色渲染成像链接的样子却不可点（视觉欺骗）。应改成 `<Link href={/compose?work=}>` |
| P3-3 | `:352-356` vs `:362-363` | 「未回收伏笔」徽标用 `ctx.openForeshadows.length`，列表却过滤掉了本地 `resolvedFores`。回收一条后徽标仍是旧数字，最长 45s 才对上 |
| P3-4 | `:2110-2116` | issue 的「✓」无 pending 态、可重复点击、非乐观更新（要等请求回来才消失），且面板内没有"撤销/查看已解决"的入口（后端 `PATCH resolved:false` 支持） |
| P3-5 | `:947`、`:1552`；`issues.service.ts:43` | `listByWork` 服务端 `take: 200` 截断，前端既不知情也不提示；`PersonCard.runCheck` 还在这 200 条里做客户端过滤，issue 多的作品可能漏掉该角色的问题 |
| P3-6 | `:187-191` | 45s 轮询不感知 `document.hidden`，后台标签页也持续打接口（该接口还可能写库，见 P2-10） |
| P3-7 | `:158-186` | 切章时 effect 顺序导致的重复 `GET context`（详见 P2-1 后半段） |
| P3-8 | `:1953` | `{report.basisWords} 字` 没有 `toLocaleString()`，同一张卡里的其它数字都格式化了（如 `:234`、`:677`） |
| P3-9 | `:2276-2280` | `Section` 的 badge 一律用 `bg-danger`（红）显示中性计数——"本章出场人物 3""世界规则 5""风格素材 2""灵感库 8"全是红色告警底，与真正的高危色混淆 |
| P3-10 | `:76-88` | 主 Tab 的 4 个按钮没有 `role="tab"` / `aria-selected` / `aria-controls`，而同文件的「本章/全部」范围切换已经写了完整的 tablist 语义（`:1767-1802`），内部不一致 |
| P3-11 | `:2118-2122` | IssueRow 只显示"涉及 N 章"，不可点击跳章。`/analyze` 页在 B1 批次已经把 `chapterRefs` 做成"第N章 标题"chip 且可跳写作页，右栏没跟上 |
| P3-12 | `:1403-1414` vs `:1328-1332` | 抽屉头部只渲染 `pinned` 徽标，卡片上有的「禁忌」红 chip 在抽屉里消失了——恰恰是详情页最该强调禁忌 |
| P3-13 | `:851-856` | 人物搜索框无清除按钮、无"匹配 N 人"计数，搜空时只落到通用空态"没有符合条件的人物" |
| P3-14 | `:568-591` | 灵感区块不过滤 `status`，`archived` 的灵感也会列出并可插入；列表里只区分了 `used`（`:635-637`），归档项看起来和未用项一样 |
| P3-15 | `:143`；`:2229-2237` | ①「回收」只写 `status: "resolved"`，不写 `resolvedAt`（后端 DTO 支持），伏笔失去"在哪一章回收"的记录；②`formatRelative` 对无效 `generatedAt` 会渲染 `NaN 分钟前`，对时钟漂移导致的未来时间会渲染负数 |

---

## 交互点全表

> 判定列：✅ 无问题 / P#-# 对应上文缺陷编号。

| # | 位置 | 交互 | 触发后行为 | loading | 成功反馈 | 失败反馈 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | RightPanel.tsx:76 | 主 Tab「上下文」 | setTab + 卸载其它 Tab | — | 下划线 | — | P2-4 / P3-10 |
| 2 | :76 | 主 Tab「人物」 | 同上 | — | 下划线 | — | P2-4 / P3-10 |
| 3 | :76 | 主 Tab「设定」 | 同上 | — | 下划线 | — | P2-4 / P3-10 |
| 4 | :76 | 主 Tab「AI工具」 | 同上 | — | 下划线 | — | P2-4 / P3-10 |
| 5 | :158-182 | 隐式：切章拉 context | `GET /chapters/:id/context` | ✅ 仅首帧 | 内容替换 | 仅首帧显示 | P1-7 / P2-1 |
| 6 | :187-191 | 隐式：45s 轮询 | 同上（静默） | ❌ 有意 | 静默替换 | ❌ 静默 | P3-6 |
| 7 | :193-195 | 隐式：`contextEpoch` 信号 | 摘要生成完成后立即重拉 | ❌ 有意 | 静默替换 | ❌ 静默 | ✅ |
| 8 | :229-237 | 「当前章」卡（只读） | 展示章号/字数/章目标 | — | — | — | ✅ |
| 9 | :240-260 | 「故事内核」卡（只读） | 展示五字段 | — | — | — | ✅ |
| 10 | :256 | 空态里的 `/compose` 文字 | 无 onClick（品牌色但不可点） | — | — | — | P3-2 |
| 11 | :263-305 | 「本章出场人物 / 主要人物」卡 | 按 `charactersFallback` 改标题 + 说明 | — | — | — | ✅ |
| 12 | :314-319 | 世界规则「查看全部 →」 | Link `/world?work=` | — | 导航 | — | ✅ |
| 13 | :323-326 | 世界规则空态文案 | 静态文案 | — | — | — | P2-6 |
| 14 | :375-380 | 伏笔「第N章 埋」 | Link `/write?work=&chapter=` | — | 导航 | — | ✅ |
| 15 | :383-389 | 伏笔「回收 ✓」 | `PATCH /foreshadows/:id {status:resolved}` | ❌ 无 | 行消失 | ❌ 吞掉 | P1-6 / P3-3 / P3-15 |
| 16 | :412-419 | 前文摘要「已过期」chip | `title` tooltip 说明如何重生成 | — | — | — | ✅ |
| 17 | :428-430 | 前文摘要「暂无摘要」提示 | 静态文案指路标题栏 | — | — | — | ✅ |
| 18 | :445-450 | 写作数据「更多分析 →」 | Link `/analyze?work=` | — | 导航 | — | ✅ |
| 19 | :689-700 | 字数柱 hover | SVG `<title>` 显示"第N章 标题：X 字" | — | tooltip | — | ✅ |
| 20 | :568-591 | 隐式：灵感库首屏加载 | `GET /inspirations?workId&limit=10` | ❌ 无 | 区块出现 | ❌ `catch {}`（区块直接不渲染） | P2-7 / P3-14 |
| 21 | :615-620 | 灵感库「展开 / 收起」 | 本地 setState | — | 列表展开 | — | ✅ |
| 22 | :642-648 | 灵感「插入」 | `onInsertText(content)` + `POST /inspirations/:id/mark-used` | ❌ 无 | 1.2s 显示「✓」 | ❌ mark-used 失败静默 | P3-14 |
| 23 | :468-495 | 「风格素材」卡（只读） | 展示 cap 3 素材 + 用途说明 | — | — | — | ✅ |
| 24 | :771-785 | 隐式：人物列表加载 | `GET /works/:id/characters` | ✅ 骨架屏 | 列表 | ✅ 整 Tab 红字 | ✅ |
| 25 | :788-804 | 隐式：本章人物集合加载 | `GET /chapters/:id/context` | ❌ 无（空列表闪现） | chip/筛选生效 | 降级为空 Set | P1-4 / P2-10 |
| 26 | :851-856 | 人物搜索输入 | 本地过滤 name + aliases | — | 列表变化 | — | P3-13 |
| 27 | :865 | 筛选 chip「本章相关」 | 按 `inChapterIds` 过滤 | — | 高亮 | — | P1-4 |
| 28 | :865 | 筛选 chip「主角线」 | hero + heroine | — | 高亮 | — | ✅ |
| 29 | :865 | 筛选 chip「配角」 | ally + other | — | 高亮 | — | ✅ |
| 30 | :865 | 筛选 chip「反派」 | villain + mystery | — | 高亮 | — | ✅ |
| 31 | :865 | 筛选 chip「全部」 | 不过滤 | — | 高亮 | — | ✅ |
| 32 | :968-1006 | 人物卡整行（展开/折叠） | 本地 setState | — | 箭头翻转 | — | ✅ |
| 33 | :987-991 | 人物卡「本章」chip | 由 `inChapterIds` 决定 | — | — | — | P1-4 |
| 34 | :1052-1061 | 「查看详情」 | Link `/characters?work=&active=` | — | 导航 | — | ✅ |
| 35 | :1062-1069 | 「插入正文」 | `onInsertText(name)` | ❌ 无 | 1.2s「✓ 已插入」 | 编辑器缺失时 disabled + title | ✅ |
| 36 | :1070-1076 | 「查一致性」 | `GET /works/:id/issues?scope=character` | ✅「检查中…」 | inline 列表 / ✓ | ✅「检查失败，请重试」 | P1-5 / P3-5 |
| 37 | :904-910 | 「去人物页新建 / 管理」 | Link `/characters?work=` | — | 导航 | — | ✅ |
| 38 | :1133-1154 | 人物空态 | 文案随 filter/hasAny 变 | — | — | — | ✅（未选章节时文案略偏，见 P2-8 同源） |
| 39 | :1181-1195 | 隐式：世界条目加载 | `GET /works/:id/world-entries` | ✅ 骨架屏 | 列表 | ✅ 整 Tab 红字 | ✅ |
| 40 | :1197-1213 | 隐式：本章规则集合加载 | `GET /chapters/:id/context` | ❌ 无 | segment 生效 | 降级为空 Set | P1-4 / P2-10 |
| 41 | :1242-1253 | segment「本章相关」 | 按 `inChapterIds` 过滤 | — | 高亮 | — | P1-4 |
| 42 | :1242-1253 | segment「全部」 | 不过滤 | — | 高亮 | — | ✅ |
| 43 | :1242-1253 | segment「禁忌」 | `e.forbidden` 过滤 | — | 高亮 | — | ✅（上一轮 ⚠️ 已修） |
| 44 | :1242-1253 | segment「时间线」 | `category==="history"` 过滤 | — | 高亮 | — | P2-11 |
| 45 | :1345-1350 | 条目卡「查看」 | 打开 480px 抽屉 | — | 抽屉 | — | ✅ |
| 46 | :1351-1358 | 条目卡「插入引用」 | `onInsertText(title)` | ❌ 无 | 1.2s「✓ 已插入」 | disabled + title | ✅ |
| 47 | :1278-1284 | 「打开世界观」 | Link `/world?work=` | — | 导航 | — | ✅（上一轮 🎭 已修） |
| 48 | :1364-1389 | 设定空态 | 文案随 seg/hasAny 变 | — | — | — | ✅ |
| 49 | :1401 | 抽屉遮罩点击 | 关闭 | — | 关闭 | — | P2-9 |
| 50 | :1415-1421 | 抽屉「×」 | 关闭（有 aria-label） | — | 关闭 | — | P2-9 |
| 51 | — | 抽屉 Esc 键 | **未实现** | — | — | — | P2-9 |
| 52 | :1546-1571 | 隐式：issues + report 加载 | `GET issues` + `GET reports/latest` | ✅「加载中…」 | 列表/报告卡 | ✅ 红条 | P2-12 |
| 53 | :1772-1788 | 范围「本章」 | 加 `chapterId` 参数重查 | ✅（52） | 高亮 + 提示条 | — | P2-8 |
| 54 | :1789-1802 | 范围「全部」 | 去掉 `chapterId` 重查 | ✅（52） | 高亮 + 提示条 | — | ✅ |
| 55 | :1807-1813 | 「本章体检」 | `POST /chapters/:id/check` + `waitForTask(30s)` | ✅ spinner + 全组禁用 | 「本章体检完成」 | ❌ 失败也说完成 | P1-2 / P2-2 / P2-3 |
| 56 | :1814-1820 | 「全文体检」 | `POST /works/:id/analyze` + `waitForTask(60s)` | ✅ spinner | 「全文体检完成」 | ❌ 提前完成 + 失败也说完成 | P1-1 / P1-2 / P2-2 / P2-3 |
| 57 | :1821-1827 | 「生成本章梗概」 | `POST /chapters/:id/summarize` + `waitForTask(45s)` | ✅ spinner | 结果卡 +「梗概已生成」 | 部分（400 会显示后端文案），失败/超时误报成功 | P1-2 / P2-3 |
| 58 | :1834-1844 | 「设为本章目标」 | `GET detail` + `PATCH /chapters/:id {goal}` | ✅「应用中…」 | 「✓ 已设为本章目标」 | ✅ 红条 | **P0-1** |
| 59 | :1845-1850 | 梗概卡「关闭」 | 清空 `summaryResult` | — | 卡消失 | — | ✅ |
| 60 | :1854-1859 | 「提取本章伏笔」 | `POST /chapters/:id/extract-hooks` + `waitForTask(45s)` | ✅ spinner | 候选列表 + 计数 | 超时被说成"未识别到伏笔候选" | P1-2 / P2-5 / P2-3 |
| 61 | :1866-1881 | 伏笔候选 checkbox ×N | 本地 setState（默认全选） | — | 勾选态 | — | ✅ |
| 62 | :1903-1912 | 「勾选项加入伏笔库」 | 串行 `POST /works/:id/foreshadows` | ✅「入库中…」 | 逐条「已入库」 | ✅ 红条，但状态不一致 | P1-3 |
| 63 | :1913-1918 | 伏笔候选「关闭」 | 清空 `hookCandidates`（不可恢复） | — | 卡消失 | — | P2-4 |
| 64 | :1937-1991 | 报告卡（只读） | 综合分 / 4 metrics ↑↓ / 三档计数 / 相对时间 | — | — | — | P3-8 / P3-15② |
| 65 | :2010-2016 | 提示条内「查看全部」 | `setChapterFilter(false)` | ✅（52） | 列表切换 | — | ✅ |
| 66 | :2073-2081 | IssueGroup 折叠（高/中/低） | 本地 setState（high 默认展开） | — | ▾/▸ | — | ✅ |
| 67 | :2104-2109 | IssueRow 标题（展开 detail/fix） | 本地 setState | — | 展开 | — | ✅ |
| 68 | :2110-2116 | IssueRow「✓」标已处理 | `PATCH /issues/:id {resolved:true}` | ❌ 无 | 行消失 | ✅ 红条 | P3-4 |
| 69 | :2118-2122 | IssueRow「涉及 N 章」 | 纯文本，不可点 | — | — | — | P3-11 |
| 70 | :2039-2043 | 「查看全部 AI 任务历史 →」 | Link `/ai-history` | — | 导航 | — | ✅（未带 `?workId=`，小遗憾） |
| 71 | :1592/1614/1659/1714 | 隐式：busyMsg 3s 自动消失 | `setTimeout` 清空提示 | — | — | — | P2-4（卸载后泄漏） |
| 72 | :599/963/1311 | 隐式：插入成功态 1.2s 复位 | `setTimeout` | — | — | — | ✅ |

---

## 做得好的地方

1. **`charactersFallback` 在上下文 Tab 被诚实消费**（`:269` 标题从"本章出场人物"改成"主要人物"，
   `:272-276` 补一句"本章正文未识别到出场角色，以下为作品主要角色"）。这是全项目里少见的
   "兜底数据不冒充真数据"处理，值得推广到人物/设定 Tab（P1-4 就是照着这个标准提的）。
2. **前文摘要的 `stale` 呈现很完整**：黄色「已过期」chip + 摘要文字灰化 + `title` tooltip 直接告诉用户
   "打开该章点标题栏「摘要需更新」重新生成"（`:412-425`）。数据陈旧性对用户可见且给了下一步动作，
   是 D5 维度的范本。
3. **5 个数据加载 effect 全部有 `alive` 卸载守卫**（`:163/179`、`:776/782`、`:793/801`、`:1186/1192`、
   `:1202/1210`、`:568/588`），定时器也都有 `clearInterval`。唯一漏网的是 `reload()`（P2-12），
   说明模式是对的、只是有一处没跟上。
4. **`AIToolButton` 的长任务反馈**（`:508-550`）：active 时换成 brand 边框 + 旋转 spinner，
   同时把同组 4 个按钮全部 disabled，点击 100ms 内就能确认"系统收到了"，也杜绝了并发重复触发。
5. **上一轮判为 🎭/❌ 的动作层已全部补齐并验证可用**：人物卡三按钮、设定卡「插入引用」、
   两个曾经永久 disabled 的导航按钮（`:904`、`:1278`）、伏笔章节定位 Link、世界规则「查看全部」、
   「生成本章梗概」「提取本章伏笔」、「禁忌」segment + 红描边红 chip（`:1314-1332`）。
   这一轮的问题全部集中在失败路径与数据真实性，动作层本身的验收可以关闭。
