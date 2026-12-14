# A4 · AI 任务交互层（hook + 候选浮层 + 卡住面板 + 工具 modal）交互审计

> 审计日期：2026-08-30 · 只读审计，未修改任何业务代码
>
> **审计范围（完整读取）**
> - `ai-novel-studio/src/lib/hooks/useEditorAITask.ts`（193 行）
> - `ai-novel-studio/src/components/editor/InspireCandidatesPopover.tsx`（410 行）
> - `ai-novel-studio/src/components/StuckPanel.tsx`（205 行）
> - `ai-novel-studio/src/components/tools/ToolsHost.tsx`（1251 行）
>
> **交叉验证读取**
> - 前端：`lib/api.ts`、`components/Editor.tsx`、`components/AIContinueBar.tsx`、`components/editor/ChapterEditor.tsx`、`app/(work)/write/WriteShell.tsx`、`components/ui/select.tsx`、`app/(desktop)/page.tsx`
> - 后端：`modules/tools/{controller,service,prompts}`、`modules/ai-tasks/{sse.controller,enqueue-editor-task}`、`modules/quota/quota.service`、`modules/inspirations/inspirations.service`、`modules/chapters/{chapters.service,dto}`、`modules/characters/dto`、`modules/world-entries/dto`、`modules/works/dto`、`main.ts`
> - Worker：`processors/ai-task.processor.ts`、`processors/editor-{inspire,rewrite-polish}.ts`、`services/progress-publisher.ts`、`prompts/inspire-builders.ts`
> - 共享类型：`packages/shared/src/ai-task-types.ts`
>
> **交互点清单：共 70 个**（按钮与可点击元素 31 / 输入控件 19 / 隐式（SSE 事件·生命周期·容器行为）20）

## 摘要

这个域的"快乐路径"做得相当扎实：24 个编辑器任务、4 个工具 modal、候选收藏、导入落库都是真接口，前后端字段与上限也基本对得上，工具 modal 甚至做了导入进度和局部失败提示。真正的问题全部集中在**异常路径与生命周期**上。

最要命的三条：第一，`useEditorAITask` 的 SSE 只按"任务"绑定，不按"章节"绑定——流式续写进行中切换章节，AI 文本会写进**新章节**的正文并被 1.5s 自动保存落库；第二，`es.onerror` 里既不 `close()` 也不停止重连，一旦终态事件在 Redis 事件缓存过期（10 分钟）后才重连，就会陷入"连上→服务端 500ms 后关流→再连"的**无限重连循环**，同时 UI 卡在"连接断开"但正文仍在被写入；第三，写作页同时存在**三个互不感知的 hook 实例**（Editor / AIContinueBar / StuckPanel），各自的 `busy` 只管自己，用户可以让两条流同时往同一个 Tiptap 文档里写。

另外有一类系统性缺陷：hook 只本地化了 `QUOTA_EXCEEDED`，其余错误码原样甩给用户（"失败：AI_LLM_TIMEOUT · LLM timeout"），而 Editor.tsx 干脆**完全不渲染失败态**——从 AI 助手 4 Tab、BubbleMenu、卡住面板派发的任务失败时用户看不到任何提示。工具 modal 侧则是"生成中可被 Esc 关掉、结果直接丢失、没有取消、没有 AbortController"，以及大纲导入把 N 卷全塞进卷一、把 stub 文本写成"手动摘要"污染后续 AI 上下文。

| 级别 | 数量 |
| --- | --- |
| P0 | 1 |
| P1 | 5 |
| P2 | 15 |
| P3 | 9 |

---

## 缺陷清单

### [P0-1] 流式任务进行中切换章节，AI 文本会写进**另一个章节**并被自动保存

- **位置**：`ai-novel-studio/src/lib/hooks/useEditorAITask.ts:123-134`（`task_progress` 监听）；`ai-novel-studio/src/components/AIContinueBar.tsx:110-112`；`ai-novel-studio/src/app/(work)/write/WriteShell.tsx:653-661`
- **交互点**：点「续写一段 / 写到章末 / 整体润色」→ 流式生成中（10-60s）→ 在左栏点另一个章节
- **维度**：D3 逻辑（生命周期）/ D4 数据流
- **现象**：
  - `AIContinueBar` 与 `Editor` 都**不会因为切章而卸载**。`WriteShell.tsx:653` 的渲染条件是 `workId && activeChapterId`，切章时两者都仍为真，组件保持挂载；`ChapterEditor.tsx:177-186` 的重置 effect 也只是对同一个 Tiptap 实例 `setContent`，实例本身不重建。
  - hook 只在 `run()` 被调用的那一刻从 `cbRef.current` 读一次 `chapterId`（`useEditorAITask.ts:86`），之后 EventSource 与 `onDelta` 完全不再校验章节。
  - `onDelta` 无条件把 delta 推给 `inserterRef.current?.push(delta)`，而 inserter 通过 `getEditor()` 拿的是**当前**编辑器实例（`streaming-insert.ts` 的 `createStreamingInserter(() => editorRef.current)`）。
  - 插入触发 `onUpdate` → `WriteShell.handleDocChange` → 1.5s 后 `flushSave`，而 `flushSave` 用的是 `detailRef.current`（`WriteShell.tsx:188`），即**切换后的新章节**。
- **影响**：为第 3 章生成的续写段落被追加到第 4 章正文并静默落库；第 3 章什么都没得到。用户如果没盯着屏幕，事后只会发现"第 4 章莫名多了一段不属于它的文字"，且这段文字已经进了版本历史。切「写到章末」这类 30-60s 的长任务时极易触发。
- **证据**：`WriteShell.tsx:186-259`（flushSave 用 detailRef）、`WriteShell.tsx:280-294`（handleChapterSelect 只 flush 正文，不碰 AI 任务）、`useEditorAITask.ts:190`（只在**卸载**时关流，切章不卸载）
- **建议**：hook 增加 `useEffect(() => { if (taskIdRef.current) void cancel(); }, [chapterId])`，或在 `run()` 时把 `chapterId` 存进 ref，`task_progress` 里比对 `chapterIdRef.current === runChapterId` 不一致就丢弃 delta 并 `cancel()`。最低限度也应在切章时禁止继续插入。

---

### [P1-1] `es.onerror` 不关流也不阻断重连 → 终态事件丢失时进入无限重连循环

- **位置**：`ai-novel-studio/src/lib/hooks/useEditorAITask.ts:164-174`
- **交互点**：任何流式/非流式 AI 任务运行期间网络闪断、笔记本休眠、代理掐线
- **维度**：D3 逻辑 / D2 反馈
- **现象**：

```164:174:ai-novel-studio/src/lib/hooks/useEditorAITask.ts
        es.onerror = () => {
          // 服务端正常 close 也会触发 onerror，做幂等防御
          if (esRef.current === es) {
            // 如果还没 succeeded/failed，把它认为失败
            setState((s) =>
              s.kind === "streaming"
                ? { kind: "failed", taskId: tid, code: "SSE_CLOSED", message: "连接断开" }
                : s,
            );
          }
        };
```

  这里只改了 state，**没有调 `es.close()`**。按 SSE 规范，脚本没有 `close()` 的连接会自动重连（默认 ~3s）。两个后果：
  1. **状态与行为背离**：重连成功后 `task_progress` 监听里 `if (data.delta) cbRef.current.onDelta?.(data.delta)`（L128）是**无条件执行**的，而 `setState` 有 `s.kind === "streaming"` 的守卫（L129-133）。于是 UI 停在"失败：SSE_CLOSED · 连接断开"，正文却还在被持续写入、字数计数不再更新。
  2. **无限重连**：`progress-publisher.ts:24-25` 对事件 LIST 做了 `LTRIM 0 99` + `EXPIRE 600`（10 分钟）。若休眠超过 10 分钟后唤醒，浏览器重连 → `sse.controller.ts:194-196` 重放为空 → L246-252 发现 `task.status === "succeeded"` 于是 `setTimeout(finish, 500)` 关流 → 客户端从未收到终态事件、也从未 `close()` → 3.5 秒后再连 → **循环到页面关闭为止**。每次重连服务端都会 `new IORedis(...)`（`sse.controller.ts:198`）建一条新订阅连接。
- **影响**：轻则错误提示撒谎（说断了其实还在写），重则一个后台标签页持续每 3.5 秒打一次 `/ai-tasks/:id/stream`，服务端反复建 Redis 连接。
- **证据**：`apps/worker/src/services/progress-publisher.ts:22-26`（LTRIM 100 + EXPIRE 600）、`apps/api/src/modules/ai-tasks/sse.controller.ts:194-196, 246-252`
- **建议**：`onerror` 里区分两种情况——已有终态 state 时直接 `closeStream()`；仍在 streaming 时记一个重试计数，超过 2-3 次就 `closeStream()` 并置 failed。同时给 `task_progress` 的 `onDelta` 加上"当前 state 必须是 streaming"的守卫。

---

### [P1-2] 三个 `useEditorAITask` 实例互不感知，可同时向同一编辑器流式写入

- **位置**：`ai-novel-studio/src/components/Editor.tsx:446-485`、`ai-novel-studio/src/components/AIContinueBar.tsx:95-120`、`ai-novel-studio/src/components/StuckPanel.tsx:37-44`
- **交互点**：在 AIContinueBar 点「续写一段」（生成中）→ 再去 Editor 的 AI 助手 Tab 点「整体润色 / 增强冲突」
- **维度**：D3 逻辑（竞态）/ D4 数据流
- **现象**：
  - 写作页同时挂载三个 hook 实例（`WriteShell.tsx:638-661` 渲染 Editor + AIContinueBar，Editor 内部再渲染 StuckPanel）。
  - 防重入守卫是**各自局部的**：`AIContinueBar.tsx:148` 用自己的 `busy`，`Editor.tsx:490` 用自己的 `running`。一个实例在跑，另一个的按钮**不会**被禁用。
  - 后端 `enqueueEditorTask` 对编辑器任务**没有任何去重**（`enqueue-editor-task.ts:77-158` 全文无 pending 检查），两个任务都会真实入队并计费。
  - 两条流的 `onDelta` 都指向同一个 Tiptap 实例，输出交错。更糟的是 rewrite/polish 走"替换模式"：`Editor.tsx:453-462` 在第一个 delta 时按 `replaceRangeRef` 的 `pmFrom..pmTo` 删除范围，而这个范围是在**另一条流已经插入若干文字之前**计算的（`Editor.tsx:498-505`），位置已经漂移 → **删掉的是错误的一段正文**。
- **影响**：正文被两段 AI 文本交错污染；rewrite 场景下还会误删一段用户已写内容。可撤销，但用户通常在自动保存后才发现。
- **证据**：`enqueue-editor-task.ts:136-158`（直接 create + add，无 pending 去重）；AGENTS.md「已知限制」里记录的去重仅针对 `enqueueChapterTask`，不覆盖编辑器任务
- **建议**：把 AI 任务运行态提到 WriteShell 层（context 或单例 hook），任一实例 busy 时全局禁用所有 AI 入口；或在 hook 内部用一个模块级的"当前活跃任务"注册表拦截并发 `run()`。

---

### [P1-3] Editor 里由本 hook 驱动的任务失败**完全无提示**（静默失败）

- **位置**：`ai-novel-studio/src/lib/hooks/useEditorAITask.ts:145-157, 175-184`（失败态只入 state）；消费侧 `ai-novel-studio/src/components/Editor.tsx` 全文无 `ai.state.kind === "failed"` 渲染
- **交互点**：AI 助手 4 Tab × 24 张卡任意一张、BubbleMenu 的 4 个快捷动作 + 自由改写、卡住面板派发的 `run_task`
- **维度**：D2 反馈
- **现象**：hook 把失败写进 `state`，但不提供任何默认呈现。`Editor.tsx` 只在 `running` 时渲染"生成中 + 取消"（L907-917），**没有任何分支渲染 `failed`**（对 `Editor.tsx` 全文检索 `失败/error/state.code`，命中的只有标题保存 L634、章目标保存 L675、SummaryBadge 自己的 L1230-1248，与 `ai.state` 无关）。用户点击后："生成中"闪一下就消失，正文没变化，没有任何错误。
- **影响**：以下全部静默失败——配额超限 403 `QUOTA_EXCEEDED`（saas 模式）、选区 > 5000 字 `AI_SELECTION_TOO_LONG`、`bubble_rewrite` 缺 hint `AI_HINT_REQUIRED`、LLM 超时 / 限流 / schema 校验失败。用户唯一能做的是反复点击，每次都真实入队计费。
- **证据**：`enqueue-editor-task.ts:90-121`（这些 400 的抛出点）、`quota.service.ts:202-239`（403 抛出点）；对比 `AIContinueBar.tsx:204-208` 是有失败渲染的 —— 同一个 hook 两个消费方反馈不一致
- **建议**：要么给 hook 加一个可选的默认 toast/inline 呈现，要么在 Editor 的 AI 助手区补一行与 `AIContinueBar.tsx:204-208` 同款的失败提示（并把英文码人话化，见 P2-1）。

---

### [P1-4] 大纲导入把 N 卷全部塞进「卷一」，卷标题与定位被静默丢弃

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:558-588`（`OutlineGenResult.importAll`）
- **交互点**：大纲生成器 → 卷数选 2 或 3 → 生成 → 点「导入到当前作品」
- **维度**：D4 数据流 / D5 数据反馈
- **现象**：

```566:572:ai-novel-studio/src/components/tools/ToolsHost.tsx
      for (const vol of output.volumes) {
        for (const ch of vol.chapters) {
          const created = await apiChapters.create(workId, {
            title: ch.title,
            goal: ch.logline,
          });
```

  外层遍历了 `output.volumes`，但 `apiChapters.create` **没有传 `volumeId`**。后端 `chapters.service.ts:118-127`：`dto.volumeId` 缺省时一律取 `order` 最小的那一卷。于是 3 卷 × 10 章的大纲，30 章全部落进卷一；`vol.title`（"卷二 · xxx"）和 `vol.positioning`（本卷定位）**从未被写入任何地方**。
- **影响**：结果面板明明按 3 个卷分组展示、卷标题和定位一字不落，导入后打开 `/outline` 却是卷一下面 30 章的平铺列表。用户看到的预览和落库结果不一致，且卷级信息（AI 生成的核心产出之一）永久丢失。
- **证据**：`apps/api/src/modules/chapters/chapters.service.ts:118-137`（选卷逻辑与"没卷就建卷一"兜底）；`apiVolumes.create` 是存在的（`lib/api.ts:275-276`），只是这里没用
- **建议**：导入时先对每个 `vol` 调 `apiVolumes.create(workId, { title: vol.title, description: vol.positioning })`，再把该卷的章节带上 `volumeId` 创建。

---

### [P1-5] 大纲导入用 `PATCH /chapters/:id/summary` 写 stub，把每章摘要**锁成"手动"**并污染续写上下文

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:573-576`
- **交互点**：同上，「导入到当前作品」
- **维度**：D4 数据流 / D5 数据反馈
- **现象**：

```573:576:ai-novel-studio/src/components/tools/ToolsHost.tsx
          // 顺便把 conflict 写进 summary（lite hint）
          await apiChapters
            .patchSummary(created.id, `冲突：${ch.conflict}`)
            .catch(() => {});
```

  后端 `chapters.service.ts:324-331` 的 `updateSummary` 语义是「**用户手改摘要**」——它会写 `summaryEditedAt: new Date()`。而 `summaryStateOf`（L92-103）只要 `summaryEditedAt` 非空就判定为 `manual`，AGENTS.md 明确记录 manual 的作用是「挡住 AI 自动覆盖」。
- **影响**：
  1. 导入的每一章标题栏都显示"摘要 · 手动"，用户从没手改过；
  2. worker 的摘要写回会一直让位，除非用户逐章点「生成摘要」主动解锁；
  3. 更实质的伤害是 `ContextBuilder` 的 `prevSummaries` 会把"冲突：剧门刺客"当作前一章的摘要喂给续写 prompt——这不是摘要，是一个 5 个字的标签，直接降低后续所有 AI 续写的上下文质量。
  4. `.catch(() => {})` 把失败完全吞掉，导入者不知道哪几章的 summary 没写成。
- **证据**：`chapters.service.ts:91-103`（summaryState 判定）、`chapters.service.ts:324-331`（updateSummary 写 summaryEditedAt）
- **建议**：`conflict` 属于"章节意图"而不是"章节摘要"，应拼进 `goal` 一起随 `apiChapters.create` 提交（`goal` 后端上限 500 字，`logline` ≤200 + `conflict` ≤120 完全放得下），彻底不碰 summary 字段。

---

### [P2-1] 除 `QUOTA_EXCEEDED` 外的错误码全部原样甩英文给用户

- **位置**：`ai-novel-studio/src/lib/hooks/useEditorAITask.ts:175-184`；呈现侧 `StuckPanel.tsx:90-96`、`AIContinueBar.tsx:204-208`
- **交互点**：任意 AI 任务失败
- **维度**：D2 反馈
- **现象**：hook 的 catch 只对 `QUOTA_EXCEEDED` 做了本地化兜底（L179-182），SSE 的 `task_failed` 分支（L145-157）则**一律原样透传** `data.error.code / message`。Worker 侧的 message 全是英文：`mapLLMError` 产出 `"LLM timeout"` / `"LLM rate limited"` / `"LLM auth failed"` / `"LLM network error"`（`ai-task.processor.ts:405-419`、`editor-rewrite-polish.ts:157-170`），`AI_OUTPUT_INVALID` 的 message 是 `"LLM output failed schema validation"`。呈现层直接拼：`StuckPanel.tsx:92` 是 `生成失败：{state.code}` + `{state.message}`，`AIContinueBar.tsx:206` 是 `失败：{state.code} · {state.message}`。
- **影响**：用户看到"生成失败：AI_LLM_RATE_LIMITED / LLM rate limited"，既不知道发生了什么，也不知道该等一会儿还是该改配置。
- **证据**：`apps/worker/src/processors/ai-task.processor.ts:405-419`、`apps/worker/src/processors/editor-inspire.ts:85-92`
- **建议**：在 hook 里建一张 `ERROR_CODE → 中文文案` 映射（超时/限流/密钥无效/输出不合规/选区过长/缺少改写要求/章节不存在），呈现层只显示中文；英文码降级为 `title` 属性供排查。

---

### [P2-2] 没有任何超时兜底；StuckPanel 卡住后「换一批」被永久禁用

- **位置**：`ai-novel-studio/src/lib/hooks/useEditorAITask.ts`（全文无 timeout）；`StuckPanel.tsx:57-58, 114-124`
- **交互点**：打开「我卡住了」→ worker 挂掉 / 终态事件丢失
- **维度**：D2 反馈 / D3 逻辑
- **现象**：SSE 连接靠 25s 心跳保活（`sse.controller.ts:235-241`），任务若永远不产生终态事件，state 就永远停在 `streaming`。StuckPanel 的 `loading = state.kind === "starting" || state.kind === "streaming"`（L57-58），而「换一批」`disabled={loading}`（L120）——于是面板永久显示"正在结合本章上下文生成建议…"，唯一的按钮被禁用，**面板内没有取消按钮**。用户只能靠"关掉再打开"这个非显式的方式重置。
- **影响**：卡死态无出口。对比同仓库 `Editor.tsx:1195-1220` 的 `pollUntilDone` 是**有 90s 超时兜底的**——说明团队知道这个模式，只是没落到 hook 上。
- **建议**：hook 内加一个可配置超时（默认 90-120s），到点 `closeStream()` + 置 failed；StuckPanel 失败态补一个「重试」按钮。

---

### [P2-3] 工具 modal 生成中可被 Esc / × 关闭，10-30s 的 LLM 结果直接丢失且不可取消

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:101-107`（Esc）、`:122-127`（× 按钮）、`:135-145`（Spinner）
- **交互点**：任一工具 → 「开始生成」→ 生成中按 Esc 或点 ×
- **维度**：D2 反馈 / D3 逻辑
- **现象**：
  - `ModalShell` 的 Esc 监听是无条件的：`if (e.key === "Escape") onClose()`，不区分 `running`；× 按钮同理。
  - `run()` 里的 `await apiTools.xxx()` **没有 AbortController**，也没有"卸载后不 setResult"的守卫。modal 一关，组件卸载，promise 落地后 `setResult` 打在已卸载组件上（React 18 静默 no-op），结果彻底消失。
  - 后端是**同步执行**的（`tools.controller.ts:33-62` → `tools.service.runJsonTool`），关窗口完全不影响服务端继续跑完、扣 token、扣配额（`tools.service.ts:301-307`）。
  - Spinner 文案写着"请勿关闭本窗口，预计 10-30 秒"（L140-142），但 UI 既不阻止关闭也不提供取消——**提示与实际行为自相矛盾**。
- **影响**：一次被误触 Esc 就是一次白花的 LLM 调用（角色生成器 maxTokens 6000）。结果虽然落在 `AITask.output` 里（`/ai-history` 可见 JSON），但没有任何路径能把它重新导入。
- **证据**：`apps/api/src/modules/tools/tools.service.ts:216-346`（同步执行 + 无中断点）
- **建议**：`running` 时 Esc / × 改为二次确认或直接禁用；或者接 `AbortController` 真正中止请求；至少把 Spinner 文案改成与行为一致的说法。

---

### [P2-4] 作品下拉展开时按 Esc，会连同整个 modal 一起关掉

- **位置**：`ai-novel-studio/src/components/ui/select.tsx:77-85` 与 `ai-novel-studio/src/components/tools/ToolsHost.tsx:101-107`
- **交互点**：大纲/设定/角色生成器 → 点开「目标作品」下拉 → 按 Esc 想收起下拉
- **维度**：D1 设计 / D3 逻辑
- **现象**：`Select` 在 `document` 上挂 keydown 关闭下拉（L78），`ModalShell` 在 `window` 上挂 keydown 关闭 modal（L105）。两者都不 `stopPropagation`，同一次 Esc 会**依次触发**：下拉收起 + modal 关闭。
- **影响**：用户以为在收下拉，结果整个表单（题材/主题/关键词/角色坐标）被清空；如果此时结果面板已经出来了，那就是把生成结果一起丢掉。
- **建议**：`Select` 在处理 Esc 后调 `e.stopPropagation()`，或 `ModalShell` 改用捕获阶段 + 检查是否有更内层的弹层处于打开状态。

---

### [P2-5] 作品列表拉取失败被静默吞掉，用户看到的是"（暂无作品）"

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:414-422, 676-684, 932-940`
- **交互点**：打开大纲 / 设定 / 角色生成器
- **维度**：D2 反馈
- **现象**：三处都是 `apiWorks.list({ limit: 50 }).then(...).catch(() => {})` —— 空 catch。失败时 `works` 保持 `[]`，大纲生成器于是渲染 `[{ value: "", label: "（暂无作品）" }]`（L458-461），「开始生成」被 `disabled={!workId}` 锁死。
- **影响**：一个有 8 部作品的用户，遇到一次网络抖动就会看到"暂无作品"并被卡死在弹窗里，且没有任何重试入口——他会以为是数据丢了。
- **建议**：catch 里 `setError("作品列表加载失败，请重试")` 并提供重试按钮；把"（暂无作品）"严格保留给 `res.items.length === 0` 的真空态。

---

### [P2-6] 设定 / 角色批量导入：无进度、部分失败不刷新宿主、不告知已导入数量

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:805-834`（`WorldBatchResult.importSelected`）、`:1123-1154`（`CharacterBatchResult.importSelected`）
- **交互点**：设定/角色生成器结果页 → 「导入 N 条/个到作品」
- **维度**：D2 反馈 / D3 逻辑
- **现象**：两处都是 `for (const i of selected) { await api...create(...) }` 的串行循环，但相比大纲导入**缺了三样东西**：
  - 没有 `progress` 计数（大纲有，`ToolsHost.tsx:551, 577, 643-645`），按钮只显示"导入中…"，12 条规则要等十几秒；
  - 失败时 `setError(extractError(e))`，**不说"已导入 M 条后失败"**（大纲有，L583）；
  - 失败时**不调 `onImported?.()`**（大纲有，L584），于是 `/world`、`/characters` 页的 `reloadTick` 不会 +1，已经成功写入的那几条在页面上看不到，用户会以为一条都没进去而重复点击 → 重复落库。
- **影响**：局部失败后数据状态与界面状态不一致，且诱导用户产生重复数据。
- **建议**：与大纲导入对齐——加 `progress`、错误文案带已成功数量、部分成功也调 `onImported`。

---

### [P2-7] 角色导入丢弃 `appearance` 字段：预览里展示了，落库时没有

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:1131-1145` vs `:1181`
- **交互点**：角色生成器 → 勾选 → 「导入 N 个到作品」
- **维度**：D4 数据流 / D5 数据反馈
- **现象**：结果卡片明明渲染了「外观：{c.appearance}」（L1181），但 `importSelected` 只提交 `name / roleType / intro / desire(=motivation) / aliases(=tags)`，**`appearance` 直接被丢**。这与 onboarding 的处理不一致——AGENTS.md 记录 `onboarding.service.commit` 是「character.appearance 拼到 intro」，即有意保留。
- **影响**：AI 生成的外观描写（占单张角色卡约 1/4 的信息量、prompt 里明确要求"含一个反差点"）在导入后凭空消失，用户还得自己回去抄。
- **证据**：`packages/shared/src/ai-task-types.ts:155-162`（`CharacterDraft` 含 `appearance`）；`apps/api/src/modules/characters/dto.ts:34`（`intro` 上限 1000 字，`intro`≤160 + `appearance`≤160 拼接绰绰有余）
- **建议**：照 onboarding 的做法把 `appearance` 拼进 `intro`，或等 Character 增加独立字段。

---

### [P2-8] 「不绑定作品」是死路：生成完无法保存；设定生成器还宣称"可存为模板"但没有该按钮

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:711`（字段标签）、`:704-707`（modal 副标题）、`:780-898`（`WorldBatchResult` 全文无"存模板"按钮）
- **交互点**：设定/角色生成器 → 目标作品选「（不绑定作品）」→ 生成
- **维度**：D1 设计 / D2 反馈
- **现象**：
  - `WorldBatchResult` / `CharacterBatchResult` 的导入按钮 `disabled={... || !workId}`（L887、L1216），未选作品时生成完只能干看着，唯一提示是 world 侧按钮的 `title="需要先在表单选作品"`（角色侧连 title 都没有）。
  - 文件头注释和 modal 副标题都写着"结果可入世界规则 / **存为模板**"（L7、L706），但 `WorldTemplate` 的 API（`apiWorldTemplates`）在本文件里**一次都没调用**。这个出口不存在。
- **影响**：用户按提示选了"不绑定"，花 10-30s 和一次配额生成 12 条规则，然后发现无处可存——只能复制粘贴或重来。
- **建议**：要么补上「存为世界观模板」按钮（后端 `POST /world-templates` 已就绪），要么把这个选项去掉、改成必选作品。

---

### [P2-9] 大纲生成器允许 3 卷 × 30 章 = 90 章，但后端 token 预算装不下，几乎必然失败

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:467-490, 515` 与 `apps/api/src/modules/tools/prompts.ts:242`
- **交互点**：大纲生成器 → 卷数拉到 3、每卷章节数拉到 30 → 「开始生成（共 90 章）」
- **维度**：D4 数据流（前后端契约）
- **现象**：前端两个 slider 的上限（3 / 30）与后端 `clamp` 一致，看起来对齐了。但 `maxTokens: Math.min(8000, totalCh * 100 + 1000)`（`prompts.ts:242`）在 90 章时被 8000 封顶，而 90 章 × (title ≤40 + logline ≤200 + conflict ≤120 + JSON 结构) 保守估计也要 9000-12000 token。输出被截断 → `JSON.parse` 失败 → `OutputInvalidError` → 反馈式重试一次（同样的 8000 上限）→ 再失败 → `TOOL_OUTPUT_INVALID`。
- **影响**：这是 UI 明确提供、按钮上还写着"共 90 章"的组合，用户等两分钟、被计两次 LLM 费用，拿到一句英文报错。
- **证据**：`tools.service.ts:258-282`（失败后原样重试的逻辑）、`prompts.ts:129-151`（zod 允许 3 卷 × 40 章，所以校验层不拦）
- **建议**：前端按 `volumeCount * chaptersPerVolume` 给出预估耗时/风险提示，或把组合上限收敛到后端 token 预算能覆盖的范围（约 60-70 章）；后端 `maxTokens` 上限同步抬高。

---

### [P2-10] 大纲生成器喂给 LLM 的"现有章节"取的是**最前** 60 章，不是最近 60 章

- **位置**：`apps/api/src/modules/tools/tools.service.ts:132-137` 与 `apps/api/src/modules/tools/prompts.ts:200-206`
- **交互点**：对一部已有 60 章以上的作品跑大纲生成器
- **维度**：D5 数据反馈
- **现象**：查询是 `orderBy: { number: "asc" }, take: 60`——取**开头** 60 章。prompt 里 `existingChapters.slice(-5)` 于是列出第 56-60 章，并告诉模型"请从第 61 章开始续写"（`prompts.ts:202`、`:216`）。对一部 150 章的作品，这就是在拿 90 章之前的剧情当"最新进度"。
- **影响**：生成的大纲从错误的故事节点续接，内容基本不可用；结果面板上显示的「第 61 章…」章号也与实际会创建的章号（`chapters.service.ts:161-165` 取 `max(number)+1` = 151）对不上。
- **建议**：改成 `orderBy: { number: "desc" }, take: 60` 再反转，或直接 `take: -60`。

---

### [P2-11] 「我卡住了」的跳转 href 来自 LLM 输出且完全未校验，跳转还会丢 `?work=`

- **位置**：`ai-novel-studio/src/components/StuckPanel.tsx:154-161`；schema `apps/worker/src/prompts/inspire-builders.ts:463-466`
- **交互点**：卡住面板里点「看大纲」类建议
- **维度**：D1 设计 / D3 逻辑
- **现象**：

```157:160:ai-novel-studio/src/components/StuckPanel.tsx
    } else if (s.action.type === "navigate") {
      window.location.href = s.action.href;
    }
```

  `href` 的约束只有 `z.string()`（`inspire-builders.ts:465`），JSON schema 里也只是 `{ type: "string" }`（L529）——**没有前缀白名单、没有协议校验**。prompt 建议模型输出 `"/outline"`，但这是建议不是约束；模型输出的内容部分来自章节正文，存在间接 prompt 注入把 `href` 变成外链甚至 `javascript:` 的路径，而 `window.location.href = "javascript:..."` 会在应用自身 origin 下执行。
  即便模型规规矩矩输出 `/outline`，也仍有功能问题：`(work)` 路由**必须带 `?work=`**（AGENTS.md 明确），这里没有拼接；同时用 `window.location.href` 而不是 Next 的 `router.push` 会触发整页刷新，正文里未 flush 的改动和当前编辑器状态一起丢掉。
- **影响**：功能上——点了"看大纲"跳到一个缺参数的页面；安全上——一个 LLM 输出直连 `location.href` 的洞。
- **建议**：schema 里把 `href` 收成 `z.enum(["/outline"])` 之类的白名单；前端只接受以 `/` 开头（且不以 `//`、`/\` 开头）的路径，用 `useRouter().push()` 并补上 `?work=${workId}`。

---

### [P2-12] 卡住面板派发的任务在 Editor 正忙时被静默丢弃

- **位置**：`ai-novel-studio/src/components/StuckPanel.tsx:154-158` → `ai-novel-studio/src/components/Editor.tsx:1007-1010, 490`
- **交互点**：AIContinueBar 正在续写 → 打开卡住面板 → 点「直接续写」
- **维度**：D2 反馈
- **现象**：Editor 的回调是 `onRunTask={(t) => { setStuckOpen(false); runTask(t); }}`，而 `runTask` 第一行就是 `if (!chapter || !workId || running) return;`。若 Editor 侧已有任务在跑，面板关闭了、任务没起、**没有任何提示**。
- **影响**：用户点了建议，面板消失，什么都没发生。
- **建议**：`runTask` 被守卫拦下时回传一个原因，面板保持打开并提示"当前已有 AI 任务在运行"。

---

### [P2-13] 候选浮层「复制」：无成功反馈，且在非 HTTPS 环境下抛未捕获异常

- **位置**：`ai-novel-studio/src/components/editor/InspireCandidatesPopover.tsx:202-212`
- **交互点**：候选浮层选中一条 → 点「复制」
- **维度**：D2 反馈 / D3 逻辑
- **现象**：

```206:206:ai-novel-studio/src/components/editor/InspireCandidatesPopover.tsx
            navigator.clipboard.writeText(text).catch(() => {});
```

  两个问题：
  1. **零反馈**——成功没有 toast / 按钮态变化，失败被 `.catch(() => {})` 吞掉。用户点完完全无法判断是否复制成功。
  2. **非安全上下文会抛未捕获 TypeError**——`navigator.clipboard` 在 HTTP 页面下是 `undefined`，这里**没有可选链**，`.writeText` 直接抛，`.catch()` 根本轮不到执行。项目自带的 Docker 单机部署走的就是 `http://localhost:8080`（AGENTS.md「生产构建与 Docker 单机部署」），局域网内用 IP 访问就是非安全上下文。同文件同项目的 `ToolsHost.tsx:1242-1244` 用的是 `navigator.clipboard?.writeText(s).catch(...)`（可选链短路整条链，安全但同样静默），两处写法不一致。
- **影响**：HTTP 部署下点「复制」= 什么都不发生 + 控制台一条未捕获错误；HTTPS 下也只是"什么都不发生"（因为没反馈）。
- **建议**：统一封装一个 `copyToClipboard`：可选链 + `document.execCommand('copy')` 降级 + 成功时按钮短暂变「已复制 ✓」+ 失败时提示。

---

### [P2-14] 灵感生成器「收藏到灵感库」：陈旧闭包导致状态回退，且可重复落库

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:308-325, 356-363`
- **交互点**：灵感生成器结果页 → 快速点多张卡的「收藏到灵感库」
- **维度**：D3 逻辑 / D2 反馈
- **现象**：
  - `setSavedIds(new Set([...savedIds, idx]))`（L320）读的是**渲染时捕获的** `savedIds`。两次收藏在第一次 `await` 完成前先后发起时，第二次会用旧快照覆盖，**先收藏成功的那张卡会从"已收藏 ✓"退回"收藏到灵感库"**。
  - 按钮只有 `disabled={savedIds.has(i)}`（L359），**没有 in-flight 态**。同一张卡在请求返回前可以被反复点击，每次都是一条真实的 `POST /inspirations`（后端无幂等/去重，`inspirations.service.ts:109-146` 直接 create）。
  - 失败走 `alert("保存失败：" + ...)`（L323），与全站 inline `ErrorBox` 风格不一致。
  - 对比同域的 `InspireCandidatesPopover.tsx:101-117` 做得是对的（`saving/done/error` 三态 + 入口守卫），两个收藏实现质量不一致。
- **建议**：改成函数式更新 `setSavedIds((s) => new Set(s).add(idx))`，并引入与 popover 同款的 `saving` 三态。

---

### [P2-15] 候选收藏失败只显示"重试收藏"，原因被完全吞掉

- **位置**：`ai-novel-studio/src/components/editor/InspireCandidatesPopover.tsx:114-116`
- **交互点**：候选卡「☆ 收藏」失败
- **维度**：D2 反馈
- **现象**：`catch { setCollected((c) => ({ ...c, [idx]: "error" })); }` —— 异常对象没有被读取，按钮只变成红色的"重试收藏"。可能的失败包括 `WORK_NOT_FOUND`（作品被删）、`VALIDATION_FAILED`（title 为空，例如 LLM 某字段返回空串导致 `clip()` 出空标题，后端 `inspirations.service.ts:113-117` 会 400）、网络错误。
- **影响**：`VALIDATION_FAILED` 这类"重试多少次都会失败"的错误，用户会一直点"重试收藏"。
- **建议**：把 message 存进 state，作为按钮 `title` 或卡片下方的一行小字展示。

---

### [P3-1] 候选浮层无 Esc 关闭、无遮罩、无焦点管理

- **位置**：`ai-novel-studio/src/components/editor/InspireCandidatesPopover.tsx:129-133`
- **维度**：D1 设计 / D3 逻辑
- **现象**：`role="dialog"` 但没有 `aria-modal` / `aria-label`；没有 Escape 监听；没有遮罩层（正文仍可点击但浮层不会关）；打开时不移动焦点，关闭时不归还焦点。唯一的关闭方式是右上角「关闭」按钮。与 `ToolsHost.ModalShell`（有 Esc）、`Select`（有 Esc + 点外部）行为都不一致。
- **建议**：补 Escape 监听 + `aria-modal="true"` + `aria-label={titles[kind]}`。

---

### [P3-2] `ModalShell` 的遮罩点击是死代码：`stopPropagation` 有、`onClick` 没有

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:110-114`
- **维度**：D1 设计
- **现象**：外层遮罩 `<div className="fixed inset-0 ... bg-black/40">` **没有 onClick**，内层卡片却写了 `onClick={(e) => e.stopPropagation()}`——这个 stopPropagation 保护的是一个不存在的处理器。说明原本打算做"点遮罩关闭"但没接上。
- **影响**：行为上其实是安全的（避免误关丢结果），但代码意图与实现背离，后续维护者容易补上 onClick 从而引入 P2-3 的加重版。另外 modal 打开时**未锁 body 滚动**，背景页面仍可滚动。
- **建议**：删掉这行死代码并补注释说明"故意不支持点遮罩关闭"；顺手加 `overflow: hidden` 的 body 滚动锁。

---

### [P3-3] `cancel()` 后已插入的半截 AI 文本不回滚也不提示

- **位置**：`ai-novel-studio/src/lib/hooks/useEditorAITask.ts:67-77`
- **维度**：D2 反馈
- **现象**：`cancel()` 先 `closeStream()` 再发 DELETE，然后乐观置为 `cancelled`。但后端取消是协作式的（worker 每 ~1s 查一次 redis flag），且**已经插进正文的那半段文字不会被撤销**。UI 只显示"已取消"。
- **影响**：用户以为"取消 = 没发生过"，实际文档里留了半段话，还会被自动保存。
- **建议**：取消时把本次流式插入的范围（rewrite 已有 `replaceRangeRef` 这类信息）一并删除，或至少提示"已生成的 N 字保留在正文中，可 ⌘Z 撤销"。

---

### [P3-4] 导入完成后勾选框仍可切换，"已导入 N 条"会跟着变

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:868-872, 1197-1201`
- **维度**：D5 数据反馈
- **现象**：成功提示写的是 `已导入 {selected.size} 条规则`，用的是**实时的** `selected.size`。导入后 checkbox 没有被 disabled（L843、L1163），用户随手取消勾选两条，提示就变成"已导入 6 条"——而实际入库的是 8 条。
- **建议**：导入成功时把数量固化进 state（`setImported({ count: selected.size })`，大纲侧已经是这么做的），并在 `imported` 后禁用 checkbox。

---

### [P3-5] 作品超过 50 部时在工具 modal 里选不到，且用户无从知晓

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:416, 678, 934`
- **维度**：D4 数据流
- **现象**：三处都写死 `apiWorks.list({ limit: 50 })`，后端 `works/dto.ts:53` 的 `@Max(50)` 就是上限，`nextCursor` 被忽略、没有搜索框。第 51 部及更早的作品（列表按 `updatedAt` 倒序）在下拉里根本不存在，也没有"仅显示最近 50 部"的提示。
- **建议**：下拉加搜索/懒加载，或至少在选项列表末尾加一行"仅显示最近 50 部作品"。

---

### [P3-6] `useToolsHost` 的 `defaultWorkId` 只在首次渲染捕获，后续变化不生效

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:40-42`
- **维度**：D3 逻辑
- **现象**：`useState(opts?.defaultWorkId)` 之后再无同步。`/characters`、`/world` 页把 `workId ?? undefined` 传进来（`characters/page.tsx:44-47`），如果首帧 `workId` 还是 `null`（URL 参数未就绪），`activeWorkId` 会永久停在 `undefined`，用户打开「AI 批量生成」时要重新选作品。
- **建议**：加一个 `useEffect(() => { if (opts?.defaultWorkId) setActiveWorkId(opts.defaultWorkId) }, [opts?.defaultWorkId])`。

---

### [P3-7] inspire 任务 6-20 秒等待期间没有候选骨架

- **位置**：`ai-novel-studio/src/components/Editor.tsx:519-523, 1014-1021`（消费侧）
- **维度**：D2 反馈
- **现象**：`runTask` 里注释写着"inspire：弹 popover skeleton"并 `setPopover({ kind, items: [] })`，但渲染条件是 `popover && popover.items.length > 0` —— **空数组不渲染**，骨架屏从来没出现过。整个等待期间唯一的反馈是 hint 输入框旁一行 11px 的"生成中"。另外任务失败时 `popover` 不会被清空，会留下一个 `{kind, items: []}` 的僵尸 state（无视觉影响）。
- **建议**：把渲染条件改成 `popover !== null`，`items` 为空时渲染 3 条骨架卡。

---

### [P3-8] 「导入到当前作品」文案在工作台语境下含糊

- **位置**：`ai-novel-studio/src/components/tools/ToolsHost.tsx:645, 627`
- **维度**：D5 数据反馈
- **现象**：从 Dashboard 打开大纲生成器时没有"当前作品"这个概念（`(desktop)/page.tsx:47` 是 `useToolsHost()` 无 defaultWorkId），目标作品是下拉里自动选中的 `works[0]`。按钮却写"导入到当前作品"、成功提示写"已导入 N 章到当前作品"。
- **建议**：文案带上作品名——「导入到《星陨之时》」。

---

### [P3-9] 「换一批」不复用刚拿到的结果；关闭再打开卡住面板会再花一次配额

- **位置**：`ai-novel-studio/src/components/StuckPanel.tsx:47-53`
- **维度**：D1 设计
- **现象**：`useEffect` 只要 `open` 从 false 变 true 就无条件 `run({ type: "stuck_suggestions" })`。没有任何缓存或时间窗判断，"关掉 → 想起来还想看 → 再打开"就是第二次真实 LLM 调用（saas 模式计入 `inspire` 类配额）。"换一批"同理，点几下就是几次调用，界面上没有任何成本提示。
- **建议**：结果带时间戳缓存 2-5 分钟，重开时先展示缓存并提供显式「换一批」。

---

## 交互点全表

| # | 位置 | 交互 | 触发后行为 | loading | 成功反馈 | 失败反馈 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **useEditorAITask.ts** |
| 1 | useEditorAITask.ts:79 | `run(input)` | POST `/works/:id/ai-tasks` + 建 EventSource | ✅ starting→streaming | ✅ succeeded 回调 | ⚠️ 仅置 state，无默认呈现 | P1-3 |
| 2 | useEditorAITask.ts:86-94 | `run` 缺 workId/chapterId | 置 failed(`INVALID`) | — | — | ⚠️ 码为自造 `INVALID` | P2-1 |
| 3 | useEditorAITask.ts:96 | `run` 内 `closeStream()` | 关旧流 | — | — | ❌ 不取消旧任务（继续计费） | P1-2 |
| 4 | useEditorAITask.ts:67-77 | `cancel()` | 关流 + DELETE `/ai-tasks/:id` | ✅ 立即置 cancelled | ⚠️ 乐观置态 | ⚠️ DELETE 失败被吞 | P3-3 |
| 5 | useEditorAITask.ts:119 | SSE `task_started` | no-op | — | — | — | ✅ |
| 6 | useEditorAITask.ts:123 | SSE `task_progress` | `onDelta` + 更新 accumulated | ✅ 字数实时 | ✅ | — | P0-1 / P1-1 |
| 7 | useEditorAITask.ts:136 | SSE `task_succeeded` | 置 succeeded + closeStream | — | ✅ | — | ✅ |
| 8 | useEditorAITask.ts:145 | SSE `task_failed` | 置 failed + closeStream | — | — | ⚠️ 英文码/英文 message 原样透传 | P2-1 |
| 9 | useEditorAITask.ts:159 | SSE `task_cancelled` | 置 cancelled + closeStream | — | ✅ | — | ✅ |
| 10 | useEditorAITask.ts:164 | `es.onerror` | 置 failed(SSE_CLOSED) | — | — | ❌ 不 close，无限重连 | **P1-1** |
| 11 | useEditorAITask.ts:175-184 | POST 异常 catch | 置 failed | — | — | ⚠️ 仅 QUOTA_EXCEEDED 本地化 | P2-1 |
| 12 | useEditorAITask.ts:190 | 卸载清理 | `closeStream()` | — | — | ❌ 不取消后端任务 | P3 |
| 13 | useEditorAITask.ts（缺） | 超时兜底 | **不存在** | — | — | ❌ | P2-2 |
| **InspireCandidatesPopover.tsx** |
| 14 | InspireCandidatesPopover.tsx:141 | 「关闭」按钮 | `onClose()` | — | — | — | ✅ |
| 15 | InspireCandidatesPopover.tsx:158 | 候选卡 onClick 选中 | `setPicked(i)` | — | ✅ 边框高亮 | — | ✅ |
| 16 | InspireCandidatesPopover.tsx:159 | 候选卡 Enter/Space | `setPicked(i)` | — | ✅ | — | ✅ |
| 17 | InspireCandidatesPopover.tsx:170 | 「☆ 收藏」 | POST `/inspirations`(source=ai) | ✅ "收藏中…" | ✅ "✓ 已收藏" | ⚠️ "重试收藏"，原因被吞 | P2-15 |
| 18 | InspireCandidatesPopover.tsx:202 | 「复制」 | `navigator.clipboard.writeText` | ❌ | ❌ 无 | ❌ 吞掉 + HTTP 下抛异常 | **P2-13** |
| 19 | InspireCandidatesPopover.tsx:214 | 「插入光标处」 | `onInsert(text)` + `onClose()` | — | ✅ 浮层关闭+文本入正文 | ⚠️ editor 为 null 时静默 no-op | P3 |
| 20 | InspireCandidatesPopover.tsx:80-88 | `KIND_TO_INSPIRATION` 映射 | 7 个 InspireKind 全覆盖 | — | — | — | ✅ |
| 21 | InspireCandidatesPopover.tsx:129 | 浮层容器 | 无 Esc / 无遮罩 / 无焦点管理 | — | — | — | P3-1 |
| **StuckPanel.tsx** |
| 22 | StuckPanel.tsx:47-53 | 打开面板自动 run | `stuck_suggestions` 任务 | ✅ 文案 | ✅ 渲染建议列表 | ✅ 显示但含英文码 | P2-1 / P3-9 |
| 23 | StuckPanel.tsx:75 | 「×」关闭 | `onClose()` | — | — | — | ⚠️ 不取消在跑的任务 |
| 24 | StuckPanel.tsx:114 | 「换一批」 | 重跑任务 | ✅ disabled | ✅ | ✅ | P2-2 / P3-9 |
| 25 | StuckPanel.tsx:97-101 | 空结果态 | "暂时没有建议" | — | — | — | ⚠️ 无 CTA |
| 26 | StuckPanel.tsx:156-158 | 建议行 → `run_task` | `onRunTask(taskType)` | — | — | ❌ Editor 忙时静默丢弃 | P2-12 |
| 27 | StuckPanel.tsx:159 | 建议行 → `navigate` | `window.location.href = href` | — | — | — | **P2-11** |
| 28 | StuckPanel.tsx:166-171 | `rest` 类不可点 | `disabled` + `cursor-default` | — | — | — | ✅ |
| 29 | StuckPanel.tsx:62 | 面板容器 | 无 Esc / 无点外部关闭 | — | — | — | P3 |
| **ToolsHost.tsx — 公共壳** |
| 30 | ToolsHost.tsx:45-50 | `open(kind, workId)` / `close()` | 挂载/卸载对应 modal | — | — | — | P3-6 |
| 31 | ToolsHost.tsx:101-107 | ModalShell Esc | 无条件 `onClose()` | — | — | — | **P2-3 / P2-4** |
| 32 | ToolsHost.tsx:122 | ModalShell「×」 | `onClose()` | — | — | — | P2-3 |
| 33 | ToolsHost.tsx:110-114 | 遮罩点击 | **无 onClick**（stopPropagation 死代码） | — | — | — | P3-2 |
| **ToolsHost — 灵感生成器** |
| 34 | ToolsHost.tsx:230 | 题材 input | 受控 | — | — | — | ✅ |
| 35 | ToolsHost.tsx:238 | 调性 input | 受控 | — | — | — | ✅ |
| 36 | ToolsHost.tsx:247 | 关键词 input | 提交时按 `[,，、\s]` 切分 | — | — | — | ✅ |
| 37 | ToolsHost.tsx:255 | 生成条数 range(3-8) | 与后端 clamp 3-8 一致 | — | ✅ 标签显示当前值 | — | ✅ |
| 38 | ToolsHost.tsx:266 | 「取消」 | `onClose()` | — | — | — | ✅ |
| 39 | ToolsHost.tsx:273 | 「开始生成」 | POST `/tools/inspire_seeds` | ✅ Spinner | ✅ 结果面板 | ✅ ErrorBox（英文 message） | P2-1 / P2-3 |
| 40 | ToolsHost.tsx:357 | 「收藏到灵感库」 | POST `/inspirations`(kind=custom, source=ai) | ❌ 无 in-flight 态 | ✅ "已收藏 ✓"（会被覆盖） | ⚠️ `alert()` | **P2-14** |
| 41 | ToolsHost.tsx:364 | 「复制」 | `copyText`（可选链，安全） | ❌ | ❌ 无 | ❌ 静默 | P2-13 |
| 42 | ToolsHost.tsx:374 | 「↻ 再来一组」 | 清 result 回表单页 | — | ✅ | — | ✅ |
| 43 | ToolsHost.tsx:380 | 「完成」 | `onClose()` | — | — | — | ✅ |
| **ToolsHost — 大纲生成器** |
| 44 | ToolsHost.tsx:455 | 目标作品 Select | 设置 workId | — | ✅ | ❌ 拉取失败显示"暂无作品" | **P2-5** |
| 45 | ToolsHost.tsx:469 | 卷数 range(1-3) | 与后端 clamp 一致 | — | ✅ | — | ✅ |
| 46 | ToolsHost.tsx:479 | 每卷章节数 range(3-30) | 与后端 clamp 一致 | — | ✅ | — | P2-9（组合超 token） |
| 47 | ToolsHost.tsx:495 | 附加指引 textarea | 受控 | — | — | — | ✅ |
| 48 | ToolsHost.tsx:504 | 「取消」 | `onClose()` | — | — | — | ✅ |
| 49 | ToolsHost.tsx:511 | 「开始生成（共 N 章）」 | POST `/tools/outline_gen` | ✅ Spinner | ✅ 卷章列表 | ✅ ErrorBox | P2-9 / P2-10 |
| 50 | ToolsHost.tsx:638 | 「导入到当前作品」 | 串行 N× `POST /chapters` + N× `PATCH /summary` | ✅ `导入中… m/N` | ✅ 绿条 | ✅ "已导入 M 章后失败" | **P1-4 / P1-5** |
| 51 | ToolsHost.tsx:631 | 「完成 / 取消」 | `onClose()` | — | — | — | P3-8（文案） |
| **ToolsHost — 设定生成器** |
| 52 | ToolsHost.tsx:712 | 目标作品 Select（含"不绑定"） | 设置 workId | — | ✅ | ❌ 同 #44 | P2-5 / **P2-8** |
| 53 | ToolsHost.tsx:724 | 题材 input | 受控 | — | — | — | ✅ |
| 54 | ToolsHost.tsx:732 | 主题 input | 受控 | — | — | — | ✅ |
| 55 | ToolsHost.tsx:741 | 生成条数 range(4-12) | 与后端 clamp 一致 | — | ✅ | — | ✅ |
| 56 | ToolsHost.tsx:752 | 「取消」 | `onClose()` | — | — | — | ✅ |
| 57 | ToolsHost.tsx:758 | 「开始生成」 | POST `/tools/world_batch` | ✅ Spinner | ✅ 规则列表 | ✅ ErrorBox | P2-3 |
| 58 | ToolsHost.tsx:843 | 规则 checkbox | toggle 选中 | — | ✅ | — | P3-4（导入后仍可切） |
| 59 | ToolsHost.tsx:879 | 「导入 N 条到作品」 | 串行 N× `POST /world-entries` | ⚠️ 仅"导入中…"，无进度 | ✅ 绿条 | ⚠️ 不说已导入几条、不刷新宿主 | **P2-6** |
| 60 | ToolsHost.tsx:878 | 「完成 / 取消」 | `onClose()` | — | — | — | ✅ |
| **ToolsHost — 角色生成器** |
| 61 | ToolsHost.tsx:991 | 目标作品 Select（含"不绑定"） | 设置 workId | — | ✅ | ❌ 同 #44 | P2-5 / P2-8 |
| 62 | ToolsHost.tsx:1003 | 题材 input | 受控 | — | — | — | ✅ |
| 63 | ToolsHost.tsx:1011 | 附加提示 input | 受控 | — | — | — | ✅ |
| 64 | ToolsHost.tsx:1035 | 角色坐标 6× number input | 字符串态，空串合法，0-6 夹取 | — | ✅ 合计实时显示 | — | ✅ 已修复模式 |
| 65 | ToolsHost.tsx:1054 | number input onBlur | 空串归一为 "0" | — | ✅ | — | ✅ |
| 66 | ToolsHost.tsx:1068 | 「取消」 | `onClose()` | — | — | — | ✅ |
| 67 | ToolsHost.tsx:1074 | 「开始生成（N 个角色）」 | POST `/tools/character_batch` | ✅ Spinner | ✅ 角色卡列表 | ✅ 前置拦 total 0 / >20 | ✅ 前后端上限一致 |
| 68 | ToolsHost.tsx:1163 | 角色 checkbox | toggle 选中 | — | ✅ | — | P3-4 |
| 69 | ToolsHost.tsx:1207 | 「导入 N 个到作品」 | 串行 N× `POST /characters` | ⚠️ 无进度 | ✅ 绿条 | ⚠️ 同 #59 | P2-6 / **P2-7**（丢 appearance） |
| 70 | ToolsHost.tsx:1207 | 「完成 / 取消」 | `onClose()` | — | — | — | ✅ |

> 注：#64/#65 是 AGENTS.md 记录的"受控数字输入 0 删不掉"修复。经核对，**4 个 modal 里的数字输入只有角色生成器用的是 `<input type="number">`**，其余（灵感条数 / 卷数 / 每卷章节数 / 设定条数）全部是 `<input type="range">` slider——range 不存在清空态，因此不需要字符串态修复。该修复模式在本域内**已完整覆盖**，无遗漏。

---

## 做得好的地方

1. **角色生成器的上限三方对齐**：UI 前置校验 `total > 20` 禁用按钮（`ToolsHost.tsx:1076`）→ service 层 400 拦截（`tools.service.ts:194-201`）→ zod `max(20)`（`prompts.ts:348`）。三层完全一致，还带了解释性注释说明为什么是 20。这是本次审计里唯一一处"前端不会让用户提交注定被后端拒绝的请求"的范例，值得推广到大纲生成器（见 P2-9）。
2. **大纲导入的串行进度与局部失败处理**：`导入中… 12/30` 的实时进度 + "已导入 M 章后失败" + 部分成功也调 `onImported` 刷新宿主（`ToolsHost.tsx:551-587`）。这套模式应该原样复制到设定/角色导入（P2-6 就是它俩没抄）。
3. **候选浮层的收藏三态**：`saving / done / error` 按下标独立记录，入口有 `if (collected[idx] === "saving" || "done") return` 守卫，函数式 setState（`InspireCandidatesPopover.tsx:101-117`）。比同域 `InspireSeedsResult.saveOne` 的实现好一个档次。
4. **SSE 断线重放的服务端基建是完整的**：`id: ${seq}` 正确下发（`sse.controller.ts:189`）、Redis LIST 缓存 100 条 + `Last-Event-ID` 过滤（`sse.controller.ts:194-196`、`progress-publisher.ts:22-26`）。前端只要补上 `onerror` 里的 close/退避（P1-1），整条链路就能真正做到"闪断不重复、不丢字"。
5. **后端 `normalizeToolOutput` 的容错**：4 个 kind 全覆盖根级数组包裹与别名键归一 + zod 失败后反馈式重试降温（`tools.service.ts:258-282, 421-491`）。真实 LLM 的字段漂移在到达前端之前就被吸收了，前端结果面板因此可以直接渲染而不用到处写 `?? ""`。
