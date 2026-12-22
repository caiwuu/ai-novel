# AI 小说工坊 — 开发说明

> **开工前必读：[`产品文档.md`](./产品文档.md)**
>
> 产品的宗旨是让长篇小说像软件项目一样，可以被设计、被理解、被安全地修改。核心是与正文同步的**故事模型**，不是三栏界面，也不是更多的 AI 生成按钮。
>
> - 做任何功能、交互或提示词改动前，先读第 1、3 章和第 5 章对应小节，并用附录 B 自查。纯修 bug、部署、依赖类工作可以略过。
> - 产品方向以 `产品文档.md` 为准。`REQUIREMENTS.md`（由界面原型倒推）、`讨论.md`（后端实现方案）和本文件的进度记录与它冲突时，听它的。
> - 现有代码尚未达到该文档的要求（差距见第 9 章），不要拿现有实现反推产品意图。
> - 第 13 章是已拍板的决定，直接照做：首批用户是连载网文作者；写作 / 构思 / 分析合并为一个工作台；取消综合健康分；内核验证通过前暂停新增 AI 生成功能；产品名暂不改。要改变其中任何一项，先问产品负责人。

## 仓库结构（pnpm workspace）

```
ai_novel/
├── ai-novel-studio/      # 前端 Next.js
├── apps/
│   ├── api/              # 后端 NestJS + Prisma（HTTP / SSE / 入队）
│   └── worker/           # BullMQ Worker 进程（M2 起，纯 Node + ts-node-dev）
├── packages/
│   └── shared/           # 前后端共享类型
├── docker-compose.yml    # 开发依赖：Redis（PG 由用户独立容器维护）
├── docker-compose.prod.yml # 单机生产部署（pg+redis+api+worker+web+caddy）
├── Dockerfile            # 多 target：api / worker / web（Next standalone）
├── deploy/               # Caddyfile + api 入口脚本 + env.production.example
├── pnpm-workspace.yaml
├── package.json          # 根脚本
├── REQUIREMENTS.md       # 前端 UI 需求
├── 产品文档.md           # 产品方向的最高依据（开工前必读）
└── 讨论.md               # 后端方案讨论稿（实现 SoT，含 §16 M2 实施规范）
```

## 一次性准备

1. **Postgres**（用户已有 `pgvector/pgvector:pg16` 容器，root/root，5432）
   ```sh
   docker exec postgres psql -U root -d postgres -c "CREATE DATABASE ai_novel;"
   ```
2. **Redis**（M2 后用得上，M0 也一起拉起来无妨）
   ```sh
   docker compose up -d redis
   ```
3. **依赖 + 编译共享包**
   ```sh
   pnpm install
   pnpm build:shared
   ```
   注意：`@ai-novel/shared` 走"先编译再被依赖"模式（`dist/index.js` + `.d.ts`）。
   日常修改它后跑一次 `pnpm build:shared` 即可（前后端 dev 都会自动 pick up）。
4. **首次 migrate**
   ```sh
   pnpm prisma:migrate
   ```
5. **种子（local 用户 + 演示作品『星陨之时』14 章 + 角色 / 设定 / 伏笔 + 今日数据）**
   ```sh
   pnpm seed
   ```

## 日常命令

> ⚠️ **开发环境要起三个进程**：api + web + worker。只起前两个的话，界面能打开、能写作，
> 但**所有 AI 功能会永远卡在"排队中"**——任务正常入队，只是没有消费者。
> 而且别用 `a & b` 串起来跑：它们会成为同一会话的子进程，中断一个另一个跟着退。
> 详见 `README.md`「启动需要三个进程」与「排障」。

| 目的 | 命令 |
| --- | --- |
| 起前端 | `pnpm dev:web`（http://localhost:3000） |
| 起后端 | `pnpm dev:api`（http://localhost:4000/api/v1） |
| 起 worker | `pnpm --filter @ai-novel/worker start:dev`（无端口；就绪标志 `[worker] ready` + `[exports] ready`） |
| 前后端并行 | `pnpm dev`（**不含 worker**，AI 功能仍会卡住，要另开终端起 worker） |
| 编译 shared | `pnpm build:shared` |
| 重灌 seed | `pnpm seed`（保守：只补新数据）|
| 重建演示作品 | `SEED_RESET_DEMO=1 pnpm seed`（强制换正文 + 删多余章）|
| Prisma Studio | `pnpm prisma:studio` |
| 健康检查 | `curl http://localhost:4000/api/v1/health` |
| 生产部署（单机全栈） | `cp deploy/env.production.example .env && docker compose -f docker-compose.prod.yml up -d --build` |

## 已就绪的接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/health` | 进程 + DB 心跳 |
| GET | `/api/v1/auth/me` | 单机模式直接返回 local 用户 |
| GET | `/api/v1/works` | 我的小说列表（cursor 分页，按 `updatedAt` 倒序）|
| POST | `/api/v1/works` | 新建作品（封面色板/图标可选，未传时随机）|
| GET | `/api/v1/works/:id` | 作品详情（含五字段故事内核） |
| PATCH | `/api/v1/works/:id` | 更新作品（title/genre/style/tags/targetWords/status/五字段；`null` 清空，`undefined` 跳过） |
| DELETE | `/api/v1/works/:id` | 软删作品（幂等；列表/详情/搜索/回收站自动隐藏其子资源） |
| GET | `/api/v1/dashboard` | 桌面工作台一次性聚合（greeting + today + recent + totals）|
| GET | `/api/v1/works/:workId/chapters` | 章节 + 卷列表（左栏一次拿齐）|
| POST | `/api/v1/works/:workId/chapters` | 新建章节（自动分配 number/order，可指定 `volumeId`、`insertAfter`）|
| GET | `/api/v1/chapters/:id` | 章节详情（含 ProseMirror JSON 正文）|
| PATCH | `/api/v1/chapters/:id` | 自动保存：title/status/flags/goal/summary/contentJson；**必传 `version`**（乐观锁）；可选 `activeSeconds`（写到 UsageDaily.minutesActive）|
| DELETE | `/api/v1/chapters/:id` | 软删 |
| POST | `/api/v1/onboarding` | 创建引导草稿，返回 `OnboardingDraft` |
| GET | `/api/v1/onboarding/:id` | 取草稿（前端刷新时恢复进度，存 localStorage）|
| PATCH | `/api/v1/onboarding/:id` | 增量更新草稿字段（800ms 防抖）|
| POST | `/api/v1/onboarding/:id/commit` | **事务提交**：草稿 → Work + 卷一 + 第1章 + 选中的 Character / WorldEntry；返回 `{ workId, firstChapterId }`，幂等 |
| DELETE | `/api/v1/onboarding/:id` | 放弃草稿（committed 后 409） |
| GET / POST | `/api/v1/works/:workId/characters` | 角色 list / create |
| PATCH / DELETE | `/api/v1/characters/:id` | 角色更新 / 删除 |
| GET / POST | `/api/v1/works/:workId/world-entries` | 世界规则 list / create |
| PATCH / DELETE | `/api/v1/world-entries/:id` | 世界规则更新 / 删除 |
| GET / POST | `/api/v1/works/:workId/foreshadows` | 伏笔 list / create |
| PATCH / DELETE | `/api/v1/foreshadows/:id` | 伏笔更新 / 删除 |
| POST | `/api/v1/onboarding/:id/generate` | 启动 5 子任务并行 + 串行编排，返回 `{ parentTaskId, childTaskIds }`（M2）|
| POST | `/api/v1/onboarding/:id/regenerate-titles` | 单独重跑标题生成 |
| GET | `/api/v1/onboarding/:id/generation` | 拉取最近 10 个子任务状态（SSE 兜底用） |
| GET | `/api/v1/onboarding/:id/stream?taskId=` | SSE：`task_started/succeeded/failed/cancelled` + `parent_progress`，支持 `Last-Event-ID` 重放 |
| DELETE | `/api/v1/ai-tasks/:id` | 取消任务（父任务级联子任务） |

错误响应统一为 `{ error: { code, message, details? } }`（讨论.md §0.4）。
关键错误码：`CHAPTER_VERSION_CONFLICT`（带 `details.current/sent`）、`VALIDATION_FAILED`、`CHAPTER_NOT_FOUND`、`WORK_NOT_FOUND`、`ONBOARDING_NOT_FOUND`、`ONBOARDING_ALREADY_COMMITTED`、`ONBOARDING_ALREADY_GENERATING`、`AI_TASK_NOT_FOUND`、`AI_LLM_TIMEOUT`、`AI_LLM_RATE_LIMITED`、`AI_OUTPUT_INVALID`。

## 环境变量

后端 `apps/api/.env`：

```
APP_MODE=single                # single | saas
PORT=4000
DATABASE_URL=postgresql://root:root@localhost:5432/ai_novel?schema=public
REDIS_URL=redis://localhost:6379
APP_SECRET=                    # saas 模式必填(JWT HS256 + OAuth state),openssl rand -hex 32

# api 端同步 LLM(M7.3 Tools)与 worker 共用配置
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=
LLM_DEFAULT_MODEL=deepseek-chat
LLM_MOCK=0
```

Worker `apps/worker/.env`（M2 起）：

```
DATABASE_URL=postgresql://root:root@localhost:5432/ai_novel?schema=public
REDIS_URL=redis://localhost:6379
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=                   # 留空 + LLM_MOCK=1 即用 mock provider
LLM_DEFAULT_MODEL=deepseek-chat
LLM_TIMEOUT_MS=90000
LLM_MOCK=1                     # 调试期固定输出，绕开真实 API
WORKER_CONCURRENCY=4
```

`APP_MODE=single` 下所有请求 `userId='local'`，无需登录；切到 `saas` 后启用 JWT/OAuth（M6）。

## 当前进度

- [x] **M0** 骨架：NestJS + Prisma schema 全表 + TenantGuard + Health
- [x] **M1.1** Auth/me + Works CRUD（list/create/detail）+ Dashboard 聚合 + 全局 ErrorFilter + Seed
- [x] **M1.2** 章节 CRUD + ProseMirror 正文（字数/校验）+ 自动保存（version 乐观锁）+ UsageDaily 增量
- [x] **M1.3** 前端切真 API：dashboard / works 列表 / write 编辑器（自动保存 / 乐观锁冲突弹窗 / 全局今日数据轮询）
- [x] **M1.4** OnboardingDraft 五接口（POST/GET/PATCH/commit/DELETE）+ 草稿提交事务（Work + 卷一 + 第1章 + 勾选角色/世界规则，事务回滚验证、commit 幂等）+ Character / WorldEntry / Foreshadow CRUD；前端 `/works/new` 接真 API（草稿恢复 + 防抖 PATCH + commit 跳转 `/write`），TopBar ProjectSwitcher / SubNav / TopBar tabs 都按 `?work=` 转发；`(work)/characters` `(work)/world` 切真 API（按角色 roleType / 世界观 category 上色，无字段时温和占位，新建走 prompt 简易 UI）
- [x] **M1.4 收尾** 后端补 `PATCH /works/:id`（五字段 + 元信息）；`(work)/compose` 接真 API：5 字段 textarea + 800ms 防抖 PATCH 自动保存（编辑→保存→重入恢复闭环已 e2e 跑通），中右两栏改成"主要人物 / 世界规则 / 大纲进度"按真数据展示+占位 hint；`(work)/outline` 接 chapters API：卷视图 timeline + 章视图卡片用真数据，章卡 link 到 `/write?work=&chapter=`，新建卷按钮先禁用待 M3 OutlineDraft
- [x] **M-OutlineLite onboarding 三幕真正落库（2026-04-30）** —— 解决"AI 生成了三幕骨架但 commit 后被丢"的问题。零 schema migration：
 - `OnboardingOutlineDraft` 加可选 `act{1,2,3}Title`（向后兼容老草稿）；`onboard_three_act` zod + json_schema + prompt 都加这 3 个 4-12 字的「卷标题」字段（system 明确"紧扣本幕戏剧重心，不写'第一幕/上卷/序章'"）；mock provider 同步加示例
 - `onboarding.service.commit` 事务从「Volume × 1」改为「Volume × 3」：卷一 description=act1 / 卷二 description=act2 / 卷三 description=act3，title=`卷N · ${actNTitle}`（缺 title 兜底"卷一/卷二/卷三"），三卷各 targetChapters=10；第 1 章仍只建 1 个挂在卷一。outline 缺失（生成失败 / 老草稿）自动退回到只建卷一的旧行为
 - `parseOutline` 顺手透传 actNTitle，避免类型层丢字段
 - 前端 0 改动：`/outline` `VolumeHeader` 已渲染 description + targetChapters，三幕骨架立刻可见。E2E（mock）跑通：act1Title="荒寺无名" / act2Title="镌名孤证" / act3Title="活着的回声" 三卷正确落库，description 是完整三幕原文
 - 老作品（M-OutlineLite 之前已 commit 的）保持现状不回填三幕；半成品草稿（已生成 outline 但没 actNTitle）commit 时副标题回退到"卷一/卷二/卷三"，这是预期行为
- [x] **M2 AI 任务平台**：新建 `apps/worker/`（BullMQ Worker，与 api 共用 Prisma + shared）；Prisma 加 `AITask.parentTaskId/streamSequence` 与 `WorkOnboarding.generationStatus/Error/lastGeneratedAt`；shared 加 5 个 Output 类型 + `SSEEnvelope`；OpenAI 兼容 `LLMClient`（baseURL 切换提供商）+ `mockLLM`（`LLM_MOCK=1` 时用）+ µUSD 价格表估算；5 套 `PromptBuilder` + zod schema 双份（worker 二次校验，json_schema 给 LLM）；`onboard_seed_all` 父任务用 BullMQ FlowProducer 编排（`titles` 与 `chapter1_outline → three_act → character_seed → world_seed` 链并行，children 全完后父 job 跑收尾）；`progressPublisher` 把 12+ 条事件 publish 到 Redis（同时 LIST 缓存 100 条供 `Last-Event-ID` 重放）；API 加 `OnboardingController.generate / regenerate-titles / generation` + `AiTasksController` 提供 SSE 流和取消接口；前端 `/works/new` Step 4 接 SSE：5 张卡用 `running/done/error` 真状态显示，第一张 titles 出来时自动预填 `state.title`，`task_succeeded(onboard_seed_all)` 后自动跳 Step 5；E2E mock 跑通：12 条 SSE 事件按预期顺序到达，DB 写回 5 项内容齐全
- [skip] TopBar hydration mismatch：实际由 cursor 浏览器扩展注入 `data-cursor-ref` 属性导致，与业务无关，生产环境不出现

## 前端开发说明

- 前端依赖 `@ai-novel/shared`（编译产物形式），改完 shared 记得 `pnpm build:shared`。
- `.env.local` 中配置 `NEXT_PUBLIC_API_BASE_URL`（默认 `http://localhost:4000/api/v1`）。
- 业务路由：
  - `/`（桌面工作台 dashboard）
  - `/works`（我的小说）
  - `/works/new`（创建引导）
  - `/write?work=:workId&chapter=:chapterId?`（写作 IDE，必带 work 参数）
  - `/login`（登录）
- 章节自动保存：编辑器节流 1500ms；带 `version` 乐观锁；保存中再次输入时排队、保存完毕后立即续传一次。后端冲突会弹"用我的修改覆盖 / 放弃我的修改"对话框。
- 全局"今日数据"通过 `useTodayStats()`：30s 轮询 + `notifyUsageChanged()` 立即刷新（保存成功时调用）。
- 创建引导：`/works/new` 进入即 POST 创建草稿，draftId 存 localStorage（`ai-novel:onboarding-id`），刷新可恢复；每次步骤切换 / 字段变更 800ms 防抖 PATCH；Step 5 commit 成功后清掉 localStorage 跳到 `/write?work=...&chapter=...`；Step 4 已接 M2 SSE：点「开始生成」 → POST `/onboarding/:id/generate` 拿 `parentTaskId` → `new EventSource(/onboarding/:id/stream?taskId=…)`，监听 5 类事件 dispatch 到 5 张卡的 `idle/running/done/error`；父任务 `onboard_seed_all` 完成后自动 setStep(5)，断线兜底走 `apiOnboarding.detail` 拉一次结果。
- (work) 子路由（`/write` `/compose` `/characters` `/world` `/outline` `/analyze`）必须带 `?work=`：TopBar 三 tab、SubNav 四 tab、ProjectSwitcher 都会自动透传当前 URL 的 work 参数。`/people` `/worldview` 是 L1 全局聚合视图（跨作品），需要 `/users/me/characters` 这类全局接口，**M1.4 暂未涉及，仍用 mock，与 M2-M4 一同处理**。
- 故事内核页（`/compose`）：左栏 5 textarea（500 字上限）→ 800ms 防抖 PATCH `/works/:id`；离开页面前 flush 一次。`useState` 维护 baseline，diff 出真正改动字段才发请求；`null` 表示清空。
- 大纲页（`/outline`）：完全跟着 `/works/:workId/chapters` 走，没有 OutlineDraft 之前不能"新建卷"也不显示卷描述（M3 加 OutlineDraft 表后再升级）；点章卡跳到 `/write?chapter=`。
- [x] **M3 上下文与 Digest** 完成
  - [x] **M3.1** 规范：讨论.md §17 + 决策 D16-D19（summary/digest 拆字段、3 级触发、ContextBuilder 5 阶剪裁、SSE token 8 字符/200ms 节流）
  - [x] **M3.2** ChapterDigest 异步生成：Prisma 加 `digest/digestEditedAt/contentHash/digestVersion`（migration `m3_chapter_digest`）；shared 加 `chapter_digest` type / `ChapterSummaryOutput / ChapterDigestOutput / WriteContextDTO / CreateEditorAITaskInput` / SSE `task_progress(delta,accumulated)` / 3 个错误码；worker 加 `chapter-builders.ts`（chapter_summary 60-100 字、chapter_digest 250-500 字 + scenes + beats）+ `chapter-context.ts`（拉作品五字段 / 上一章 summary / 截 5k plainText）+ `chapter-writer.ts`（用户手改保护：startedAt < editedAt 跳过；contentHash 期间变化也跳过）+ `processChapterTask` 分支；API 加 `enqueueChapterTask`（同 chapter+type pending 中则去重）+ `Chapter.update` 维护 sha256/16 contentHash + 60s in-memory 防抖入队 chapter_summary + 新接口 `PATCH /chapters/:id/{summary,digest}` 与 `POST /chapters/:id/digest`；E2E（mock）跑通：①PATCH 章节正文 → contentHash 写入 → 等 65s → summary 自动生成；②`POST /chapters/:id/digest` 直接生成；③用户 PATCH summary 后立刻 POST digest，summary 不被覆盖；④同 chapter 同 type 重复 POST 返回 `skipped: true`
  - [x] **M3.3** ContextBuilder + 编辑器 5 type 流式 continue_* + SSE `task_progress` 节流：API 加 `ContextBuilderService`（5 阶剪裁，cursorPrefix 800 字 + 角色/规则/伏笔/前 3 章 summary，按 budget=8000 分配）+ `EditorTasksController`（`GET /chapters/:id/context` & `POST /works/:workId/ai-tasks`，触发段落任务前同步 inline 补缺失 summary，缺失定义为 plainText>50 且 summary=null 的前 3 章）+ `enqueueEditorTask` + `GET /ai-tasks/:id/stream` task-level SSE；worker 加 `LLMClient.chatStream(req, onDelta)`（OpenAI 兼容 stream + `include_usage`）+ `mockLLM.chatStream`（按 80ms/6 字符模拟）+ `stream-throttle.ts`（8 字符 / 200ms 合批 + 兜底 timer flush）+ `continue-builders.ts` 5 个（paragraph/dialog/action/psych/to_end，纯 text 输出，不强 JSON）+ `write-context.ts` worker 端轻量 ContextBuilder 复刻；`ai-task.processor.ts` 加 `processContinueTask` 流式分支，调用 `chatStream + throttle.push/flush + markSucceeded`。E2E mock 跑通：①`GET /chapters/:id/context` 返完整 5 阶字段；②5 个 continue type 各发 5-7 条 task_progress + task_succeeded，节流后每条 delta 平均 12-18 字符；③第 3 章 continue → 自动 inline enqueue 第 2 章 chapter_summary；④非法 type / chapter 返 `AI_TASK_INVALID_INPUT` / `CHAPTER_NOT_FOUND`
  - [x] **M3.4** 前端接入：①`RightPanel` 上下文 Tab 整段重写为接 `apiAiTasks.context(chapterId)` 真数据（当前章 / 故事内核 / 本章相关人物 / 世界规则 / 未回收伏笔 / 前 3 章摘要，按 chapter 切换刷新，loading / error 兜底）；②`/lib/hooks/useEditorAITask.ts` 封装单任务 SSE：`run(input)` → POST createEditorTask → `new EventSource(ssePathForTask)` → 监听 `task_started/progress/succeeded/failed/cancelled` → 暴露 `state`（idle/starting/streaming{accumulated}/succeeded/failed/cancelled）+ `cancel()`；③`AIContinueBar.tsx` 浮动工具条放在编辑器下方，5 个 type 按钮 + 短/中/长长度切换，点击后流式 `editor.commands.insertContent(delta)` 实时打字机效果；④`ChapterEditor` 加 `onEditorReady(editor)` 上抛 Tiptap 实例；`Editor` 透传；`WriteShell` 持有实例传给 `AIContinueBar`；⑤`OnboardingDraft` 补全 `generationStatus/generationError/lastGeneratedAt`（M2 漏补的字段），修 compose 页 `accent` 类型 narrowing 与 dashboard 多余 export。E2E（真 DeepSeek）：发 continue_paragraph → 12 条 task_progress + task_succeeded，DeepSeek 续写自动用上"燕未央 / 铜铃 / 玉佩"等前文角色，并埋下"无名剑谱 / 剧门追的是剑谱"新钩子，文风与正文一致
- [x] **M4 一致性与体检** 完成
  - [x] **M4.1** 规范：讨论.md §18 + 决策 D20-D23（digest 为输入、Issue 持久化 + ai_rerun resolved、5 分钟 analyze_full 防抖、增量 chapter_check 用 contentHash）；ConsistencyIssue level 三档化（high/mid/low）+ 8 类 category；consistency_full 角色 cap=8 / 规则 cap=6；analyze_full 5min 内复用旧 report
  - [x] **M4.2** Prisma：扩 `ConsistencyIssue`（taskId / resolvedBy / category / chapterRefs 索引，level→high|mid|low）+ `Chapter.analyzedAt|analyzedHash`（migration `m4_consistency_extend`）；shared 加 `analysis-types.ts`：`ConsistencyIssueDTO / IssueLevel / IssueScope / IssueCategory / ChapterCheckOutput / PacingCheckOutput / CoreCheckOutput / AnalysisReportPayload / AnalysisReportDTO / RunAnalyzeResponse / RunChapterCheckResponse / UpdateIssueInput` + 4 个错误码；API 加 `enqueueChapterCheck`（contentHash 命中即 cached / pending 中即复用）+ `enqueueAnalyzeFull`（5min report / 进行中 parent 双重防抖）+ `IssuesService / ReportsService / IssuesController`：`POST /chapters/:id/check`、`POST /works/:workId/analyze`、`GET /works/:workId/issues`、`PATCH /issues/:id`、`GET /works/:workId/reports/{latest,:id}`
  - [x] **M4.3** Worker：5 个 builder（chapter_check / consistency_character / consistency_world_rule / pacing_check / core_check）含强 JSON schema + zod；`analyze-context.ts` 5 个 ctx loader 直接读 digest（角色按 hero→other 排 cap 8、规则按 pinned desc cap 6、core_check 拉全书 chapter digest）；`analyze-writer.ts` 含 chapter_check（写 conflictScore/excitementScore/pacingLabel/flags + 旧 issues 标 ai_rerun + 新 issues 入库 + analyzedHash）/ consistency_*（同 scope+scopeId 旧 issues ai_rerun + 写新）/ foreshadow_lost（纯 SQL，gap≥8 章发 mid，≥15 发 high）/ pacing_check（lows → pacing scope）/ core_check（drifted → core scope）/ writeAnalysisReport；`processAnalyzeLeafTask` + `runAnalyzeLLM` 反馈式重试（zod 失败把 issues 摘要塞回 user 再跑一次降温）；`analyze-orchestrator.ts` 父任务编排 8 阶（progress 1→15→40→60→75→95→100，pull 章节 / 缺 digest 同步补 / chapter_check 增量 / 8 角色一致性 / 6 规则一致性 / 伏笔 SQL / pacing+core / 写 AnalysisReport），所有 leaf 直接同进程同步执行（创 AITask 行 + publishToParent 进度）。E2E（真 DeepSeek）：①POST /chapters/:id/check 8s 跑完，3 issues 落库 + chapter 派生字段写入 + flag=warn；②POST /works/:workId/analyze 30s 跑完（3 章 work），7 子任务 + 9 issues + AnalysisReport 写入 + 综合分 49 + 4 metrics + issuesSummary {high:3,mid:3,low:3}
  - [x] **M4.4** 前端：`apiAnalyze / apiIssues / apiReports` API client；RightPanel 加 `workId` prop；`AIToolsTabContent` 整段重写：体检入口（本章/全文，按"本章/全部"过滤切换）+ `pollUntilDone` SSE `task_succeeded` 监听（替代轮询）+ "最新体检报告"卡（综合分 + 4 metrics current/baseline/上下箭头 + issuesSummary 三档统计）+ "待解决问题"列表按 high/mid/low 折叠分组，每条展示 scope / category / 涉及章数，可展开看 detail+fix，✓ 标记 resolved（PATCH /issues/:id）。Sidebar 章节列表自动消费 `flags = fire/warn`，章项右侧出红/黄圆点。E2E（浏览器）：第 3 章已显示橙 dot；AI 工具 Tab 渲染体检报告（综合分 49 / 冲突密度 5.3↓ 6 / 爽点 1.7↓ 2 / 节奏 60↓ 65 / 内核 80↑ 80）+ Issues "高 1 / 中 1 / 低 1"，展开第一条 issue 显示完整证据 + ✓ 按钮
- [x] **M2.5 编辑器内 AI 工具（24 卡 + BubbleMenu + StuckPanel）** 完成
  - [x] **M2.5.1** 基础设施：shared 加 `EditorAITaskType` 18 个新 type + `RewriteOutput / PolishOutput / Inspire*Output / StuckSuggestionsOutput`；`enqueueEditorTask` 扩到 24 个 type，加 `selection / hint` 校验（bubble_rewrite 缺一即 400，选区 > 5000 字也 400）；4 个错误码 `AI_SELECTION_REQUIRED / AI_SELECTION_TOO_LONG / AI_HINT_REQUIRED / AI_OUTPUT_INVALID`；`ai-task.processor.ts` dispatcher 加 REWRITE/POLISH/INSPIRE 三个 set，分发到 `editor-rewrite-polish` / `editor-inspire`（先 stub，按 milestone 替换）。E2E：发 inspire_openings → 201 + worker stub markFailed("NOT_IMPLEMENTED")
  - [x] **M2.5.2** 6 个 paragraph_rewrite worker：`rewrite-context.ts`（选区文本 + 前后各 200 字 + 五字段 + 出场角色 cap 6 + 涉及规则 cap 6 + 未回收伏笔 cap 5；缺 selection 时按光标段落兜底）；`rewrite-builders.ts` 6 套 prompt 共用硬性约束（不引入新角色规则、保 POV/时态/人称、只输出替换文本）+ 各自重点（enhance_conflict 1-2 策略融入 / add_excitement 爽点要"发收"对位 / tune_pacing 按 chapter.pacingLabel 决定加快收紧 / restyle 按 hint 或 workMeta.style / plant_foreshadow 允许加 1-2 句、temperature 0.7 / bubble_rewrite 必填 hint）；`processEditorRewriteOrPolish` 与 continue_* 同款 chatStream + stream-throttle，输出 `{ text, origLength, newLength }`。E2E（真 DeepSeek）：enhance_conflict 把"苏离在山脚见到第一颗坠落的星辰。"（16 字）改成 74 字增强冲突版本，tune_pacing 改成 62 字调节奏版本；bubble_rewrite 校验：缺 hint 400 / 缺 selection 400 / 选区 > 5000 字 400；正确请求改成第一人称内心独白
  - [x] **M2.5.3** 6 个 polish worker：`polish-builders.ts` 与 rewrite 区别在"默认作用于段落 / 全章"+ "不改信息密度"+ "polish_compress 压到 50-70%"；6 个聚焦 = 综合 / 画面感 / 收紧 / 情绪渗透 / 修 OOC（贴角色卡）/ 风格统一；与 rewrite 共用 processor、stream-throttle 与 chatStream。E2E（真 DeepSeek）：polish_visual 把 16 字扩到 76 字感官细节版（碎石硌着鞋底 / 幽蓝涟漪 / 焦糊味）
  - [x] **M2.5.4** 7 个 inspire worker：`inspire-context.ts`（轻量：作品五字段 + 当前章 + 章末 300 字 + 已存在角色名 cap 20 + 总章数）；`inspire-builders.ts` 7 套 prompt + 7 个 zod schema + 7 个 json_schema（强约束 items 长度 5/3/4-6 / minLength / enum）；`runJsonLLMWithRetry` 从 M4 `runAnalyzeLLM` 提取共用：第一次 zod 失败把 issues 摘要塞回 user + 降温重试；`processEditorInspire` 不流式，task_succeeded 一次性 push JSON。E2E（真 DeepSeek）：inspire_openings 5 个差异化开场 / inspire_event 5 个突发事件（外冲突 / 内伤复发 / 地裂 / 第三方少女 / 玉佩异象）/ inspire_villain 3 个反派含 motive+weapon+twist / stuck_suggestions 4 条带 action（continue / outline / polish / rest），全部一次通过 schema
  - [x] **M2.5.5** 前端 hook + 组件：`useEditorAITask` 扩到支持 `selection / cursorOffset` 透传 + `state.succeeded.output` 类型放宽到 `unknown`（rewrite/polish 取 text、inspire 取 items / suggestions）；新增 `InspireCandidatesPopover.tsx` 居中浮层（按 kind 渲染候选 + 复制 + 插入光标处）；`ChapterEditor.tsx` BubbleMenu 接 4 个快捷动作（增强冲突 / 加爽点 / 调节奏 / 去水）+ 自由改写输入框（必填 hint 回车提交），`shouldShow` 钩子限制选区 ≥ 5 字才显示
  - [x] **M2.5.E2E** 真 LLM 端到端测试（DeepSeek-v4-flash）：6 个场景（onboarding / continue / rewrite-polish / inspire / summary-digest / analyze）走通，发现 10 个 bug，已修 4 个 P1：
    - **A1/A2 类型对齐**：`OnboardingCharacterDraft` `intro/motivation/appearance/tags`（之前误声明 desire/flaw/arc）；`OnboardingRuleDraft` 新增必填 `desc`（worker 实际输出）。`onboarding.service.commit` 字段映射改正：character.appearance 拼到 intro / motivation→desire / tags→aliases；worldEntry.desc 直接落库（之前丢字段）
    - **E1**：`processChapterTask` 接入 `runJsonLLMWithRetry`，summary 超 120 字时反馈式重试一次再 fail
    - **F1**：`enqueueAnalyzeFull / enqueueChapterCheck / enqueueChapterTask / enqueueEditorTask` 全部补 `workId` 字段；worker 端 `analyze-orchestrator.runChildLLM` 也回查 workId 写入子任务，方便按 work 索引 AITask
    - **F2**：`analyze-orchestrator` 6 处 leaf 任务（chapter_digest / chapter_check / consistency_character / consistency_world_rule / pacing_check / core_check）从 `chatJson + parseAndValidate` 全切到 `runJsonLLMWithRetry`；< 3 章作品自动跳过 pacing_check / core_check，避免无效 LLM 调用。3 章作品 analyze_full 25s → 16s
    - **A3 / B1 / F4 / C2**（P2-P3 4 个，2026-04-29 下午）：
      - A3：`onboarding.commit` 在 dto.selectedCharIndices/RuleIndices 为 undefined 时默认全勾选；前端无需改
      - B1：`continue-builders` 加严"长度"约束（budget±20 字 + 越界视为失败）；maxTokens 按 length 收紧（short 200 / normal 500 / long 900 tokens）；continue_to_end 至少 1000 tokens 兜底；实测 short=77 / normal=210 / long=477，全部精准命中
      - F4：`buildReport` 拉上一次 AnalysisReport.metrics 当 baseline（按 metric.name 匹配），首次才 fallback 到固定值（6/2/65/80）；二次跑实测 baseline 全对齐 current
      - C2：`RewriteContext.characters` 拓展到 `intro/desire/aliases`；`polish_ooc` prompt 重写为"3 类 OOC 偏离修复（动机错位/缺陷消失/口吻塌陷）"+ 完整角色卡注入；rewrite/polish 的 commonHeader 共用此格式（顺手把 desire 也注入）。实测把圣母腔"温和地说/相信每个人心里都有光"改成贴合 hero 角色卡的"扯了扯嘴角，那笑比哭还难看/欠我的名字你记得还"
    - 详细见 `/tmp/m25_e2e/issues.md`，剩余 P3-C1（polish_full 默认扩字 2-3 倍）/ P3-F3（consistency 空 issues 也算成本）留 V1 后微调
  - [x] **M2.5.6** Editor.tsx 4 Tab × 6 卡共 24 卡接真任务：`aiTabCards` 加 `taskType` 字段，卡片 onClick → `runTask`；输入框转可输入 hint，回车跑当前 Tab accent 卡；运行中所有卡 disabled + "取消"按钮；StuckPanel 整段重写为接 `stuck_suggestions` 真数据（kind 染色 + action 路由）；rewrite/polish UX D24 收尾：前端用 `editor.state.doc.textBetween(0, pos, "\n", "")` 算 plainText 偏移 + 解析光标所在段落 PM 范围 → 把范围打包给 worker → 第一个 SSE delta 时 `setTextSelection().deleteSelection()` 整段清空再流式追加，前后端 selection 语义完全对齐。E2E（浏览器）：发 inspire_event → 6s 出弹层 5 候选 → 选第 2 条 → 一键插入 92 字到光标处；发 enhance_conflict 段落兜底 → DeepSeek 把 16 字源段改成 86 字增强冲突版（origLength=16, newLength=86，前端按 PM 范围替换）
- [x] **M5 导出 / 通知 / 设置后端（2026-04-29）**
  - **M5.1 导出后端**：新增 `ExportTask` 模型 + `EXPORTS_QUEUE` 独立 BullMQ 队列；4 格式 + 体检报告 PDF（txt / markdown(zip) / epub / pdf / report_pdf）全打通；worker `processors/export/export.processor.ts` 走完整状态机（pending→running→succeeded/failed），完成后 30 min 内有效 signedUrl（单机版直链 `/api/v1/exports/:id/download`，多租户后续接 S3 presigned）；E2E 实测 5 格式全部 succeeded（txt 11.9KB / md 5.1KB / epub 9.4KB / pdf 273KB / report_pdf 183KB），平均耗时 0.8-0.9s
    - 兼容性兜底：mac 系统 `.ttc` 字体在 pdfkit 子集化时会崩，改成 `registerFont(name, path, family)` 三参 + try/catch，注册失败则回退默认字体（避免任务失败）
  - **M5.2 通知后端**：`Notification` 模型已就绪，新增 `NotificationsService.create` helper（exportProcessor 直接调用入库）；`GET /notifications?cursor&category&limit` 列表（含 unreadCount 实时聚合）+ `POST /:id/read` + `POST /read-all`。E2E 实测：5 个导出完成自动写 5 条 task 通知 / read-all updated=5 / category=task 筛选正常
  - **M5.3 设置后端**：`UserSettings` 模型补 `aiApiKeyEnc`（AES-256-GCM 密文，`iv:cipher:tag` base64 三段）；`SettingsService.get/update`，apiKey 字段独占处理（"" 清除 / 非空加密 / undefined 保留），DTO 永远只暴露 `hasApiKey: boolean`；主密钥来自 `APP_SECRET` env（缺省走 sha256 fallback，dev 期可用）。E2E 实测：明文 sk-test-1234567890abcdef → 落库 `D2Cl2N3rR4LakZ3d:voppxMI...`，解密往返一致
  - **M5.4 前端 TopBar 接通**：
    - `src/lib/api.ts` 加 `apiExports / apiNotifications / apiSettings` 三组客户端 + `apiBase()` helper（用于直链下载）
    - `TopBar.tsx` 三个组件 (`ExportMenu / NotificationMenu / SettingsMenu`) 全部从假数据改为接真后端：
      - **ExportMenu**：传入 activeWorkId / activeChapterId（从 URL `?work=...&chapter=...` 读），范围支持"全书 / 仅当前章"（无 chapterId 时仅当前章 disabled），点格式立即 POST + 800ms 轮询任务状态，完成后**自动触发浏览器下载** + 菜单底部"进行中"卡转"完成"态（5s 后自动收掉）；导出按钮在有进行中任务时叠紫色脉冲点；workId 缺省时整体 disable
      - **NotificationMenu**：30s 轮询红点（仅 unreadCount，不拉详情，省流量），打开时拉首屏 30 条；点单条 → POST `/:id/read` 标读 + link 是 `/api/v1/exports/:id/download` 时自动跳下载，是前端路由就 navigate；顶部一键"全部标为已读"；筛选 chip 前端做（task / system / mention）
      - **SettingsMenu**：5 个 Tab（AI 模型 / 写作偏好 / 快捷键 / 外观 / 数据），AI Tab 完整接入（provider / baseUrl / apiKey 输入 + 已设置态显示 + 清除 / 模型 / 温度 slider / 最大上下文）；写作偏好 Tab 接入（章节字数 / 自动保存秒 / 字数计数模式）；外观接入主题 toggle；快捷键和数据 Tab 暂留 placeholder。每个字段失焦或选中即刻 PATCH，底部状态栏显示"保存中…/已保存 hh:mm:ss/error"
    - **后端 E2E 验证全绿**（5 格式导出 succeeded，单文件大小 5.1KB-273KB；`apiKey` 落库密文 `iv:cipher:tag` base64 三段 + 解密往返一致；通知列表 / read-all / category 筛选全 OK）
    - 已知问题（不属 M5）：`useDismissable` hook 在 mousedown 时关闭，浏览器自动化（mcp snapshot）会被误判 click outside。真人手动操作不受影响
- [x] M6 多租户化 + 鉴权（M6.1-M6.5 + 邮件找回密码；仅微信 OAuth 因 ICP 备案未做）

## API 速查（M3.2 新增）

- `POST /chapters/:id/digest` — 强制入队 chapter_digest，返回 `{ taskId, skipped }`
- `PATCH /chapters/:id/summary` body `{ summary: string|null }` — 用户手改 summary（同时刷 summaryEditedAt，AI 之后不覆盖）
- `PATCH /chapters/:id/digest` body `{ digest: string|null }` — 用户手改 digest（同上）
- `PATCH /chapters/:id` 正文变化时自动维护 `contentHash`（sha256 前 16 字符）+ 60s in-memory 防抖入队 chapter_summary（同 chapter 多次保存会 reset 计时）

## API 速查（M3.3 新增）

- `GET /chapters/:id/context?cursor=<offset>` — 返 `WriteContextDTO`（cursorPrefix 800 字 + 五字段 + workMeta + 角色 + 规则 + 伏笔 + 前 3 章 summary，5 阶剪裁后总字符 ≤ 8000）
- `POST /works/:workId/ai-tasks` body `{ type: continue_*, chapterId, cursorOffset?, length?, hint? }` — 编辑器段落级任务统一入口；执行前会 inline 兜底 enqueue 缺失的前 3 章 chapter_summary；返 `{ taskId }`
- `GET /ai-tasks/:id/stream` — 单任务 SSE，事件类型同 onboarding 协议，新增 `task_progress { delta, accumulated }`（8 字符 / 200ms 节流）

## API 速查（M4 新增）

- `POST /chapters/:id/check` — 触发单章体检；contentHash 与 analyzedHash 命中即 `{ taskId: "(cached)", skipped: true }`，否则 `{ taskId }`
- `POST /works/:workId/analyze` — 触发全文体检（5 min 内已有 report 直接返 `{ skipped: true, cachedReportId }`）
- `GET /works/:workId/issues?level&scope&resolved&chapterId` — 查 ConsistencyIssue 列表（默认 200 条上限，按 level→createdAt 排序）
- `PATCH /issues/:id` body `{ resolved: boolean }` — 用户标 resolved/取消（resolvedBy=user）
- `GET /works/:workId/reports/latest` — 最新 AnalysisReport
- `GET /works/:workId/reports/:id` — 指定 reportId 详情

## API 速查（M2.5 新增 / 复用）

- `POST /works/:workId/ai-tasks` 扩到 24 个 `EditorAITaskType`：
  - paragraph_gen（5）：`continue_paragraph / continue_dialog / continue_action / continue_psych / continue_to_end`（M3）
  - paragraph_rewrite（6）：`enhance_conflict / add_excitement / tune_pacing / restyle / plant_foreshadow / bubble_rewrite`
  - polish（6）：`polish_full / polish_visual / polish_compress / polish_emotion / polish_ooc / polish_style`
  - inspire（7）：`inspire_openings / inspire_event / inspire_villain / inspire_supporting / inspire_punchline / inspire_twist / stuck_suggestions`
  - body 扩字段：`selection?: { from, to }`（plainText 偏移）、`cursorOffset?: number`、`hint?: string`
  - 新错误码：`AI_SELECTION_REQUIRED`（bubble_rewrite 缺选区）/ `AI_SELECTION_TOO_LONG`（> 5000）/ `AI_HINT_REQUIRED`（bubble_rewrite 缺 hint）
- `GET /ai-tasks/:id/stream` 同 M3.3：
  - paragraph_rewrite/polish 走流式 `task_progress { delta, accumulated }`，最终 `task_succeeded { output: { text, origLength, newLength } }`
  - inspire 不流式，直接 `task_succeeded { output: { items?: ..., suggestions?: ... } }`

## API 速查（功能审计修复新增，2026-08-29）

- `POST /chapters/:id/summarize` — 强制入队 chapter_summary（复用 60s 防抖任务，去重）
- `POST /chapters/:id/extract-hooks` — 提取本章伏笔候选（extract_hooks 任务，output.hooks）
- `POST /chapters/:id/suggest-scenes` — AI 建议分场（suggest_scenes 任务，output.scenes 带 anchorText；正文 < 300 字返 400）
- `POST /chapters/:id/move` body `{ direction: "up"|"down" }` — 同卷相邻章交换 order
- `GET /characters/:id/appearances` — 角色出场记录（章节顺序 + 出现次数）
- `GET /works/:workId/relations` / `POST /works/:workId/relations` / `DELETE /relations/:id` — 人物关系 CRUD（type 自由文本 ≤20 字，visible=false 为暗线）
- `GET /backup/export` — 全量 JSON 备份下载（10 类数据 + meta）
- `POST /inspirations/:id/mark-used` body `{ chapterId }` — 灵感标已用（status=used + usedInChapterIds append）
- `GET /inspirations?status=unused|used|archived` — 新增状态筛选
- `POST /works/:workId/ai-tasks` type 新增 `continue_variants`（非流式，output.variants = 3 个 {direction,text}）

## API 速查（M5 新增）

- 导出：
  - `POST /works/:workId/exports` body `{ format, scope?, scopeId?, includeAnnotations?, includeAiMarks? }` → `{ taskId }`，异步入 `EXPORTS_QUEUE`
  - `GET /works/:workId/exports?limit=20` — 当前作品的导出历史
  - `GET /exports/:id` — 单任务状态（status / progress / downloadUrl / fileSizeBytes / expiresAt / errorCode）
  - `GET /exports/:id/download` — 直接下载文件（`Content-Disposition: attachment`），过期 / 文件被清理 → 403/404
  - 错误码：`EXPORT_NOT_FOUND / EXPORT_EXPIRED / EXPORT_FILE_MISSING / EXPORT_EMPTY`
- 通知：
 - `GET /notifications?cursor&category&limit` → `{ items, unreadCount, nextCursor }`
 - `POST /notifications/:id/read` — 单条标读
 - `POST /notifications/read-all` → `{ updated }`
- 全局搜索（M7.5）：
 - `GET /search?q=` → `GlobalSearchResponse`（works/chapters/characters/worldEntries 各 cap 5；chapter 正文命中带 snippet；空 q 全空）
- 设置：
  - `GET /settings` → 含 `hasApiKey: boolean`（apiKey 永不直出）
  - `PATCH /settings` body `{ aiApiKey?: string, ...其它字段 }`，apiKey 传 "" = 清除，非空 = 加密落库
  - 错误码：`SETTINGS_API_KEY_INVALID`

详见「讨论.md §9 / §1.6 / §1.7」与「讨论.md §12 实施路线图」与「讨论.md §19 编辑器内 AI 工具」。

## V1 demo 化清理（2026-04-29）

把 M5 后还残留的"前端老占位 / 假数据"全部接到真 API。涉及：

- **TopBar.tsx**：删了"已保存 12:36:45"伪状态；UserMenu 接 `apiAuth.me()` 显示真用户名/邮箱；单机模式走 `mode === "single"` 分支只显示"数据备份(灰禁) / 关于"；Help 菜单"v0.9.2"改为读 `process.env.NEXT_PUBLIC_APP_VERSION`（来自 `next.config.ts` 注入 `pkg.version`）
- **DesktopShell.tsx**：左下导航壳通知红点接 `apiNotifications.list({ limit: 1 }).unreadCount`，30s 轮询；头像写死"默"改为读 `apiAuth.me().name[0]`，单机模式不跳 `/login`
- **RightPanel.tsx**：People Tab 和 Settings Tab 全面换真 API
  - `apiCharacters.list(workId)` + `apiAiTasks.context(chapterId).characters` 算"本章相关"集合
  - `apiWorldEntries.list(workId)` + `apiAiTasks.context(chapterId).worldRules` 算"本章相关"集合
  - 删去 mock-only 字段（`appearancesInChapter / currentEmotion / forbidden / timelineYear / relatedChapters`）；Drawer 改为读 `WorldEntrySummary` 真字段（summary / desc / rules / pinned / category）
  - 卡片渐变色 / tag 色按 `roleType` 推导（`ROLE_GRADIENT / ROLE_TAG_COLOR / ROLE_LABEL`）
- **/analyze 页**：从假 demo 整体改写为读 `apiReports.latest(workId)` + `apiIssues.listByWork(workId, { resolved: false })`；保留 ScoreCircle / RhythmChart / Metric / CharacterBars / Issue 5 个组件但全部接 `AnalysisReportPayload`（pacing.points / metrics / characterActivity / issuesSummary）
- **mock.ts**：删 `volumes / chapterContent / characters / worldEntries / works / todayStats / chartData` 共 7 大块假数据；保留 `CoverIcon` 类型 + `genreOptions / labelPool / styleOptions / oneLinerSuggestions`（这些是 `/works/new` 引导页的纯 UI 选项，不算"假数据"）

效果：用户从 Dashboard → 写作页 → Analyze 报告，整条链路看到的都是自己作品的真数据；之前"星陨之时 · 林夜 · 第24章 黑夜中的抉择"这种死内容已彻底消失。

未修复（V1 后处理，记入 backlog）：
- MCP 浏览器自动化注入 `data-cursor-ref="e10"` 导致 dev 模式 hydration warning（生产环境不影响，普通用户浏览器不复现）
- 桌面壳 Sidebar 的搜索框还是装饰（搜索功能 M7+ 再做）

## P3 微调与 M6.1 / M6.4 / M6.5 落地（2026-04-29）

### P3-C1 polish_full 扩字

之前 `polish_full` 的 user prompt 用 `eqLenHint(orig)` 强约束 ±10%，导致 LLM 对"全方位润色"的理解被压成"换说法"，体感像伪润色。新加 `expandLenHint(orig)` 给 1.5-2.5x 扩写区间，并改写 system 提示明确"补血肉，不是换说法"，priority 顺序：画面化 / 节奏 / 信息密度 / 对话保留 / 情绪入口。`maxTokens` 从 4000 → 6000 防扩写后被截。`polish_visual / polish_emotion` 也改用新增的 `mildExpandLenHint`（1.0-1.5x），因为这两类本就含"添肉"维度。`polish_compress / polish_ooc / polish_style` 保持原长（语义就是修而不扩）。前端 `Editor.tsx` polish 选项的 desc 也同步：

- 整体润色 "修语病、节奏、用词" → "补血肉，扩 1.5-2.5 倍"
- 加强画面感 "替换抽象描述为感官细节" → "添感官细节，可微涨"
- 强化情绪 "推动当前情绪曲线到位" → "补内心 / 节奏，可微涨"

### P3-F3 父任务聚合子任务成本

`analyze_full / consistency_full / onboard_seed_all` 三种父任务自身不调 LLM，markSucceeded 时写 `costMicroUsd: 0`。但用户在 AI 历史页只看父任务那一条，会误以为"这次免费"，与实际账单不符。
新增 `aiTaskService.aggregateChildrenInto(parentTaskId)`：聚合所有 `parentTaskId = X && status = succeeded` 的子任务的 `promptTokens / completionTokens / costMicroUsd`，写回父任务，`modelUsed = "aggregate"`。在 `processAnalyzeParentTask` 和 `onboard_seed_all` 父任务 markSucceeded 之后调一次。失败 / 取消的子任务不计入聚合（避免把失败 token 也算钱）。

### M6.1 邮箱密码鉴权主路

后端：

- `apps/api/src/modules/auth/`：
  - `jwt.service.ts` — HS256 JWT 签 / 校验 access token；refresh token 用 32B 随机 + sha256 hash 落 `Session.refreshHash`
  - `auth.service.ts` — argon2id 哈希、注册去重、登录创建 session、refresh 旋转策略（旧 refresh 立即撤、发新对、维持原 expiresAt）
  - `auth.controller.ts` — `/auth/me`（任何模式可用）/ `register / login / logout / refresh`（saas 模式专用，single 模式直接返 503 + `AUTH_NOT_AVAILABLE`）
  - `cookies.ts` — `an_access`（path=/api/v1，15min） / `an_refresh`（path=/api/v1/auth，30d 或 12h，httpOnly + secure(prod) + SameSite=Lax）
  - AuthModule 标 `@Global` 让 TenantGuard 能直接注入 JwtAuthService
- TenantGuard 升级：saas 模式从 `req.cookies['an_access']` 解 JWT，非 public 路由无 cookie / cookie 无效 → 401 + `UNAUTHORIZED / TOKEN_EXPIRED / TOKEN_INVALID`
- main.ts：装 cookie-parser；saas 模式启动时强制要求 `APP_SECRET`（避免无意中用 fallback key 签生产 token）
- error.filter.ts 修：之前 401 status 会吞掉业务 code（导致 `INVALID_CREDENTIALS` 显示成 `UNAUTHORIZED`）。改为只在业务层"没显式给 code"时按 status 兜底
- 错误码：新增 `WEAK_PASSWORD / TOKEN_EXPIRED / TOKEN_INVALID / USER_SUSPENDED / AUTH_NOT_AVAILABLE`
- 共享类型：`RegisterRequest / LoginRequest / AuthSuccessResponse / ForgotPasswordRequest / ResetPasswordRequest`

冒烟（saas 模式）已全过：register 201、login 200 + cookie、me 200、works 200（空列表，tenant 隔离生效）、错密码 401 INVALID_CREDENTIALS、不存在用户 401 INVALID_CREDENTIALS（防邮箱探测）、重复注册 409 EMAIL_ALREADY_EXISTS、refresh 200、logout 204、logout 后 me 401。Single 模式：register/login/refresh 返 503 + AUTH_NOT_AVAILABLE，me 直通 local user，works 不挡。

### M6.4 前端 L0 登录壳

- `src/lib/auth-context.tsx` — AuthProvider + useAuth：启动拉一次 `/auth/me`，loading=true 期间显示骨架；未登录 + 非 PUBLIC_PATHS（`/login`）→ 跳 `/login?next=<原路径>`；single 模式 me 直接成功。暴露 login / register / logout / refreshUser。
- `src/app/login/page.tsx` 改造：
  - LoginPage 顶层 useEffect：已登录 / single 模式 → `replace(next || "/")`，避免 single 用户看到登录页
  - LoginForm 接 `apiAuth.login` + 错误码本地化（`INVALID_CREDENTIALS / USER_SUSPENDED / AUTH_NOT_AVAILABLE`）
  - RegisterForm：register 后立即 login（MVP 简化，未来加邮箱验证时改这里）+ 错误码（`EMAIL_ALREADY_EXISTS / WEAK_PASSWORD`）
  - ForgotForm / OAuth 留 mock（M6.2 邮件 + Google/GitHub 一并接）
- `src/lib/api.ts` 加 `apiAuth.register / login / logout / refresh`，覆盖 401 错误下游消费
- TopBar UserMenu 重构：去掉自己的 `apiAuth.me()`，改用 `useAuth().user`；saas 模式"退出登录"接 `useAuth().logout()`，UserMenuItem 加 `onClick` prop
- DesktopShell DesktopUserAvatar 同样改成 `useAuth().user`，避免每个组件都各自轮 me

### M6.5 single→saas 迁移脚本

`apps/api/scripts/migrate-local-to-saas.ts`：把 10 张业务表中 `userId='local'` 的行 UPDATE 到一个真实 `targetUserId`，删掉 `User { id: 'local' }` 占位行。幂等（再跑一次零行）。需要先在 saas 模式注册一个真账号、记下 ulid，再跑该脚本。

涉及表：Work / Character / WorldEntry / Foreshadow / AITask / UsageDaily / WorkOnboarding / Notification / UserSettings / ExportTask。

### M6.2 OAuth Google + GitHub（2026-04-29 完成）

走"自写协议层 + adapter 抽象"，**不引入 passport**：协议本身只有 code→token→userinfo 三步，passport 在 NestJS 里要 `@nestjs/passport` + strategy class + Express session（与我们的 stateless JWT 思路冲突），自己写 ~150 行更直观。

文件：
- `apps/api/src/modules/auth/oauth/providers.ts` — `OAuthProviderAdapter` 接口 + `GoogleAdapter` / `GithubAdapter` / `MockAdapter`，由 `OAuthProviderRegistry` 统一注册。`enabled` 字段决定是否被启用（client_id+secret 齐全才算启用，mock 看 `OAUTH_MOCK=true`）。
- `apps/api/src/modules/auth/oauth/oauth.service.ts` — state 签发/校验 + callback 核心逻辑：
  - state 是独立派生密钥（`sha256(APP_SECRET + "::oauth-state")`）的 HS256 jwt，5 分钟有效，payload `{ p: provider, n: nextUrl, j: nonce }`，stateless 不落库
  - callback 三分支：
    1. `(provider, providerId)` 已绑 → 直接登录（复用 user.id）
    2. 未绑但 `info.email` 已属其他 User → 抛 `OAuthEmailExistsError` → 302 `/login?error=OAUTH_EMAIL_EXISTS&email=...`
    3. 都没命中 → `$transaction` 里同时 create User + Account（避免半成品），新用户 `passwordHash=null`、`emailVerifiedAt=now()`（前提是 provider 验过邮箱）
  - GitHub 隐藏邮箱场景：`info.email=null` 时 `email` 字段填 `${provider}_${providerId}@oauth.local` 占位，用户后续可在设置改
  - 默认 30d session（OAuth 用户视为 remember）
- `apps/api/src/modules/auth/oauth/oauth.controller.ts` — 全 `@Public`，两个路由：
  - `GET /auth/oauth/:provider[?next=/…&as=email@…]` — 起跳。`as` 仅 mock 用：把 mock 的 callback URL 里 `code` 改成 `mock:<email>`，方便 dev 一行 curl 测三种分支
  - `GET /auth/oauth/:provider/callback` — 不返 JSON，全 302：成功跳 `${OAUTH_FRONTEND_BASE_URL}${nextUrl}`，失败跳 `/login?error=<code>&email=<可选>`。错误码统一在 `ERROR_CODES`：`OAUTH_EMAIL_EXISTS / OAUTH_STATE_INVALID / OAUTH_PROVIDER_ERROR / OAUTH_PROVIDER_DISABLED / USER_SUSPENDED`
  - `next` 防开放重定向：必须以 `/` 开头、不以 `//` 或 `/\` 开头、长度 ≤ 256

前端：`ai-novel-studio/src/app/login/page.tsx`
- `OAuthSection`：Google/GitHub 用 `window.location.assign(API_BASE/auth/oauth/<provider>?next=...)` 直跳后端（不能用 fetch，要让浏览器跟完整 302 链）；微信保留 alert（M6.7）
- `OAuthErrorBanner`：从 `?error=` 解析所有 5 种 code，重点为 `OAUTH_EMAIL_EXISTS` 渲染"该邮箱已用密码注册，请先用密码登录后绑定"——MVP 不做绑定 UI，只把"为什么失败"讲清楚

部署切到真 provider（不改代码）：
1. Google Console 注册 OAuth 2.0 Client ID，redirect URI = `${OAUTH_CALLBACK_BASE_URL}/api/v1/auth/oauth/google/callback`，scope `openid email profile`
2. GitHub Settings → Developer settings → OAuth Apps，redirect URI 同上规则，scope `read:user user:email`
3. 在 `apps/api/.env` 填：`GOOGLE_CLIENT_ID/SECRET`、`GITHUB_CLIENT_ID/SECRET`、`OAUTH_CALLBACK_BASE_URL`、`OAUTH_FRONTEND_BASE_URL`，关掉 `OAUTH_MOCK`
4. 不需要重新发版

烟测（mock 模式 `APP_MODE=saas APP_SECRET=… OAUTH_MOCK=true`）三分支 + 三边界全过：
- 新用户（alice@oauth-test.local）→ 创建 User+Account + 302 `/`，cookie `an_access`/`an_refresh` 落到正确 path
- 复登（alice 再来）→ 复用 user.id + 新 session
- 邮箱冲突（先密码注册 bob，再走 mock）→ 不登录，302 `/login?error=OAUTH_EMAIL_EXISTS&email=bob@…`
- state 篡改 / Google 未配 client_id / 未知 provider → 全部按预期返错码

### M6.3 配额 + 软封（2026-04-29 完成）

走"无 Guard，业务层显式 assert"——绝大多数 CRUD 路由是免费的，把 quota 拦截固定在 AI 任务入队点就够。

新增 / 修改：
- `apps/api/prisma/schema.prisma` 加 `UserQuota`：主键 `(userId, period, bucket)`，period=`day|month`，bucket=`YYYY-MM-DD` 或 `YYYY-MM`（UTC+8）；列 `aiCalls / byCategory(JSON) / costMicroUsd(BigInt)`。Migration `20260429093055_add_user_quota`。
- `packages/shared/src/errors.ts` `QUOTA_EXCEEDED`；`api-types.ts` `AICategory`、`QuotaUsageResponse`
- `apps/api/src/modules/quota/`
  - `quota.service.ts`：核心 = `assertCanCall(userId, dbCategory)` 入队前调，超额抛 403 + details；`getUsage(userId)` 给 Settings 卡片用；plan 默认配额表（free 50/天 + $1/月，pro 500/天 + $20/月，team 2000/天 + $100/月）。dbCategory 7 种（onboarding / chapter_analysis / work_analysis / polish / paragraph_gen / paragraph_rewrite / inspire）映射成 5 大类（onboarding / analysis / polish / infer / other），落库不变只改聚合
  - `quota.module.ts`：`@Global` 让所有 enqueue 点不用各自 imports
  - `quota.controller.ts`：`GET /quota/usage` 返今日/本月用量 + plan 上限
- `apps/api/src/modules/ai-tasks/enqueue-*.ts` 五个入队函数都加可选 `quota?: QuotaService` 参数：传了就在 `prisma.aITask.create` 之前 `await quota.assertCanCall(...)`；single 模式调用方不传，behave 不变。`enqueueOnboardSeedAll` 一次启动 5 个子任务，但前置只检查一次 `onboarding` 配额（避免 free 用户启动就被吃光）；子任务 worker 成功后各自再 +1（真实计费按子任务数）
- 调用点：`editor-tasks.controller.ts` / `issues.controller.ts` / `onboarding.service.ts` 注入 QuotaService 传入 enqueue。`chapters.service.ts` 里写章节自动触发的 chapter_summary 是系统补数据，**不**传 quota（不应该计入用户配额）
- `apps/worker/src/services/quota.service.ts`：worker 端独立实现 `quotaUsageService.record(...)`（worker 不能 import api 包）。映射逻辑跟 api 端保持一致——改一边记得改另一边
- `apps/worker/src/services/ai-task.service.ts`：`MarkSucceededOpts` 加 `skipQuota?: boolean` 字段。markSucceeded 后默认调 quota record；父编排任务（onboard_seed_all / analyze_full / consistency_full）传 `skipQuota: true`，因为子任务已各自累加，父再算就重复扣

软封（isSuspended）：
- `apps/api/src/modules/auth/jwt.service.ts`：access token payload 加 `s?: 1` 字段（仅 isSuspended=true 时存在），TenantGuard 解出 token 时直接看 `payload.s`，无需查 DB
- `apps/api/src/common/tenant.guard.ts`：发现 `payload.s===1` 直接 401 USER_SUSPENDED，例外是 `POST /auth/logout`（让被封用户能正常登出清 cookie）
- access TTL 15min → 软封最长 15min 生效；`auth.service.ts.refresh` 已有 isSuspended 检查，所以下次 refresh 立即拒
- `oauth.service.ts.handleCallback` 已有 `OAuthSuspendedError` 检查，第三方登录路径同样拦

前端：
- `ai-novel-studio/src/lib/api.ts` 加 `apiQuota.usage()`
- `ai-novel-studio/src/components/TopBar.tsx`：Settings modal 加 `usage` tab，渲染 `UsagePanel`：plan 卡片（含未来"升级"按钮位）+ 今日总额进度条 + 按 5 类 category 进度条 + 本月成本进度条。颜色按 used/limit 比例切档（< 70% 绿 / 70-90% 黄 / >= 90% 红）。单机模式也开放此 tab（拿到 free 全 0 数据，不分模式 UI 一致更省心）
- `ai-novel-studio/src/lib/hooks/useEditorAITask.ts`：catch 块识别 `code==="QUOTA_EXCEEDED"`，把 message 包装成"今日 AI 额度已用完..."，AIContinueBar / StuckPanel 现有 `失败：{state.code} · {state.message}` 直接受益

调额方式（无需改代码）：
- 整体改 plan 配额：编辑 `apps/api/src/modules/quota/quota.service.ts` 顶部 `PLAN_LIMITS` 常量
- 单用户特调：`UPDATE "User" SET "plan"='pro' WHERE id='...'` 即可享 pro 配额
- 未来要给单用户定制额度：在 `UserQuota` 加 `customLimits Json` 列 + `quota.service.ts` 的 `getPlan` / 各 limit 查询里优先读 customLimits（M6.3 一期不做）

烟测验证（mock 模式）：
- /quota/usage 初始全 0 ✓ free plan 5 类 limit 显示完整
- 手动塞满 polish→30/30 → 发 polish_full ✓ 403 QUOTA_EXCEEDED + details {kind:'daily_category', category:'polish', limit:30, used:30}
- 同条件下发 inspire_event（infer 类）✓ 放行返 taskId
- DB 标 isSuspended=true → /auth/refresh ✓ 401 USER_SUSPENDED；/auth/login 重登 ✓ 同样拦；现有 access token 仍工作（设计如此，最长 15min 失效）

### M6 仍未做（按需启动）

- M6.7 微信 OAuth（合规要求 ICP 备案，留 P3）

## M7.1 L1 全局视图（2026-04-29 完成）

把 sidebar 上 6 个 L1 全局入口（之前都是 ComingSoon 占位）拆成"轻 4 + 重 2"：M7.1 完成 4 个轻量页（人物库 / 世界观设定 / AI 写作记录 / 作品数据），M7.2 留给灵感库 / 素材库（需新表 + 内容存储 + 跨页复用，工程量大）。

**核心设计**：所有 L1 页都是当前用户**跨作品**聚合视图，而 L2（如 `/people?work=` `/world?work=`）才是单作品视图。L1 数据来源永远是 `userId` 过滤后的 raw 表，不需要新存储；唯一新增的是 M7.1.4 的 `WorldTemplate`（用于跨作品打包复用世界观条目）。

### M7.1.1 AI 写作记录（/ai-history）

- shared 加 `AITaskHistoryItem / AITaskHistoryDetail / AITaskHistoryQuery / AITaskHistoryStats / RerunAITaskResponse / AITaskStatus`，6 大类聚合：`paragraph_gen / paragraph_rewrite / polish / inspire / chapter_analysis / work_analysis / onboarding`
- API：`AiHistoryModule`
 - `GET /users/me/ai-tasks/stats` 顶部统计带（今日数 / 本月数 / 本月成本 µUSD / 本月成功率 / 按类别本月分布）
 - `GET /users/me/ai-tasks` 带 `category / type / status / workId / since / until / parentOnly / includeHidden / cursor / limit`，输出 `displayTitle`（type + 关联 work/chapter 推导）+ inputPreview/outputPreview 截断
 - `GET /users/me/ai-tasks/:id` 详情含 input/output/error 全量 JSON
 - `POST /ai-tasks/:id/rerun` 复用 input 创建新任务（父任务直接拒，避免重跑整条编排）
 - `POST /ai-tasks/:id/hide` 仅前端隐藏，**不删 DB**，用 Redis SET `ai:history:hidden:{userId}`（TTL 90d）实现，避免改 schema
- 前端 `/ai-history`：StatCard ×4 + 筛选（category 7 选 / status / workId / parentOnly switch）+ 列表 + DetailPanel 侧栏（input/output JSON 折叠展示 + 重跑/隐藏按钮）
- E2E：list/stats/rerun/hide 全跑通

### M7.1.2 作品数据（/stats）

- shared 加 `WorkStatsOverview / WorkStatsTimeseries / WorkStatsHeatmap / WorkStatsByWorkItem / WorkStatsAiBreakdown`
- API：`WorkStatsModule`
 - `GET /users/me/stats/overview` 累计字数 / 章节数 / 创作天数（UsageDaily.wordsWritten>0 计） / AI 成本 / AI 任务数 / 作品数
 - `GET /users/me/stats/timeseries?metric=words|cost|aiCalls|minutes&period=day|week|month` 日/周/月聚合
 - `GET /users/me/stats/heatmap` 24×7 矩阵（v1 用 `Chapter.updatedAt` 近似，未来接 UsageHourly 改 `approximation: usage-hourly`）
 - `GET /users/me/stats/by-work` 各作品对比（字数 / 进度 / AI 任务 / AI 成本）
 - `GET /users/me/stats/ai-breakdown` 6 大类成本占比
- 前端 `/stats`：完全自绘 SVG（不引图表库），`DailyLineChart` + `HourHeatmap` + `WorkCompareTable` + `AiBreakdownChart`（饼）+ AI 占比超阈值红 banner

### M7.1.3 人物库（/people）

- shared 加 `CrossWorkCharacterItem`（继承 CharacterSummary + workTitle/workCoverColor/appearances/unresolvedIssueCount/consistencyStatus）+ `CloneCharacterInput`
- API：`CrossCharacterModule`
 - `GET /users/me/characters?workId&roleType&status&cursor&limit` 跨作品列表（聚合 CharacterAppearance 统计 appearances；按 ConsistencyIssue 计算 consistencyStatus = none/ok/warn/danger）
 - `GET /users/me/characters/compare?ids=a,b,c` 1-4 个对比（是 GET；此前文档误写为 POST）
 - `POST /characters/:id/clone` body `{ targetWorkId, includeRelations? }`：在目标作品创建独立副本；includeRelations=true 时只迁移**对外指向**且**目标作品里同名角色存在**的关系（V1 简化，避免无脑造孤儿引用）
- 前端 `/people`：搜索 + 作品/role 筛选 chip + 卡片墙 + Compare 模式（选 2-4 张，弹层并排展示） + Clone 弹窗（选目标作品 + 是否带关系）

### M7.1.4 世界观设定（/worldview）

- prisma 新表 `WorldTemplate`（`id userId name description category entryIds[] createdAt updatedAt`，`@@index userId,category`），entryIds 存源 entry 快照，apply 时按当前状态拷贝（设计：不直接共享 WorldEntry，因为各作品需要独立可改的副本，否则改 A 影响 B；如源 entry 被删，apply 时跳过该项）
- shared 加 `CrossWorkWorldEntryItem` + `WorldTemplateDTO / Create/Update/ApplyWorldTemplateInput / ApplyWorldTemplateResponse`
- API：`CrossWorldModule`
 - `GET /users/me/world-entries?workId&category&flag&cursor&limit` 跨作品规则列表（带 workTitle/workCoverColor/usedInChapterCount）
 - `GET /world-templates` / `POST /world-templates` / `PATCH /world-templates/:id` / `DELETE /world-templates/:id`
 - `POST /world-templates/:id/apply` body `{ targetWorkId }` → 把 entryIds 引用的 source WorldEntry 状态快照拷贝到目标作品，返 `{ createdEntryIds }`
- 前端 `/worldview`：双栏布局
 - 左：模板列表（"复用打包的设定"），TemplateCard 显示包含的前 3 项标题 + 应用/删除按钮
 - 右：跨作品 entry 卡片墙 + 搜索 + 作品/类别筛选 chip；勾选若干项后顶部出现"将 N 项打包为模板"按钮
 - CreateTemplateDialog（取名 + 选类别 + 描述 + 预览所选）/ ApplyTemplateDialog（选目标作品）
- E2E：18 条 entry → 创建 3-entry 模板 → 应用到《镌名孤剑》→ entry 总数 18→21（3 条副本写入）→ 删除模板，list 空 ✓
- **修过的坑**：`apiWorks.list({ limit: 100 })` 触发 `Validation failed`（后端 Max=50），改成 50 才能在弹窗里选目标作品。L1 页面如果要列作品记得 limit ≤ 50

### M7.1.5 ComingSoon 标识 + 文档收尾

`/inspire` `/material` 两个 ComingSoon 页加 `badge="M7.2 即将上线"`，告诉用户这是排队待做、不是被遗忘。

### M7.2 灵感库 + 素材库（2026-04-30 完成）

把侧栏上仅剩两个 ComingSoon 占位（/inspire / /material）做成真实可用的 L1 全局视图。两个页面共享同一套架构：搜索 + 类型筛选 + 作品归属筛选 + 仅置顶筛选 + 按类型分组的卡片墙 + 创建/编辑弹窗。

**M7.2.1 灵感库 (`InspirationItem`)**

- Prisma 加 `InspirationItem` 表：主键 ULID（前缀 `ins_`）；列 `userId / workId(可空) / kind(7 选) / title / content / tags / source(ai|manual|selection) / sourceTaskId / pinned / createdAt / updatedAt`；索引 `(userId, kind) (userId, workId) (userId, pinned)`
- kind 7 选：`opening / event / villain / supporting / punchline / twist / custom`，分别对应"开场 / 突发事件 / 反派 / 配角 / 金句 / 转折 / 自定义"
- workId 可空 = 跨作品全局灵感；非空 = 绑定具体作品
- shared 加 `InspirationItemDTO / InspirationKind / InspirationSource / InspirationListQuery / InspirationListResponse / CreateInspirationInput / UpdateInspirationInput`
- 错误码加 `INSPIRATION_NOT_FOUND`
- API：
 - `GET /inspirations?kind&workId(包含 'global')&pinnedOnly&q&cursor&limit` — 列表（默认 limit 30，最大 100；cursor 用 `createdAt_id` 复合游标；`q` 全文搜 `title/content/tags`，含中文），带 `total` 字段
 - `POST /inspirations` — 创建，源默认 `manual`
 - `PATCH /inspirations/:id` — 更新（pinned 切换 / 字段编辑）
 - `DELETE /inspirations/:id` — 永久删除
- 前端 `/inspire`：
 - 顶部标题栏（紫色 sparkle icon + 描述 + "+ 添加灵感"按钮）
 - 筛选条（搜索框 + 作品 Select + 类型 Select + 仅置顶 toggle + 总数）
 - 主区按 7 类 kind 顺序分组渲染卡片，每组显示 emoji + 类别名 + 数量
 - 卡片：渐变背景按 kind 区分（玫瑰红/橙/灰/蓝/紫/绿/灰白）+ tag chip + 标题 + 3 行截断内容 + 底栏（作品归属 / source(AI 标记) / tags / 悬停显示置顶 / 删除）+ 置顶星标
 - 添加/编辑弹窗：类型 / 归属作品 / 标题 / 内容(textarea) / 标签(空格逗号分隔) — 新增源 = manual
 - EmptyState：📚 + 引导 CTA

**M7.2.2 素材库 (`MaterialItem`)**

- Prisma 加 `MaterialItem` 表：列 `userId / workId(可空) / kind(scene|prop|dialog) / title / content / tags / usageCount(int) / pinned / createdAt / updatedAt`；同样三个索引
- kind 3 选：`scene 场景 / prop 道具 / dialog 台词模板`
- usageCount 字段为未来 AI continue 时统计"被引用次数"留位（M7.3 接入）
- shared 加 `MaterialItemDTO / MaterialKind / MaterialListQuery / MaterialListResponse / CreateMaterialInput / UpdateMaterialInput`
- 错误码加 `MATERIAL_NOT_FOUND`
- API 与 inspirations 完全对称：`/materials` 4 个 endpoint
- 前端 `/material`：与 `/inspire` 相同结构，唯一差别 = 类型只 3 个，每个分组下显示子描述（"可复用的环境/氛围/地点描写"等）+ 卡片底栏多一个 `usageCount` 显示

**M7.2.E2E** 端到端冒烟全过：
- CRUD：create/list/patch(pin)/delete/重复 delete 404 全部正确
- 校验：缺 title → 400 `VALIDATION_FAILED: title is required`；非法 kind → 400 `VALIDATION_FAILED: invalid kind`；不存在 PATCH → 404 `INSPIRATION_NOT_FOUND`
- 搜索 + 中文 query（URL encoded）+ kind/workId 筛选全部 OK
- 浏览器：/inspire 渲染 2 张卡（"夜雨开场"/"师父其实是反派"），渐变配色到位；点 "+ 添加灵感" 弹窗优雅打开（类型/作品/标题/内容/标签 5 字段）；/material 渲染 3 张卡（"江湖客栈"/"七星龙渊"/"反派经典台词"），三种 kind 分组带子描述；点"仅置顶"切到 EmptyState（共 0 条 + 添加 CTA）

**已知问题（不属于 M7.2）**：
- service 抛错时早期版本格式错（`{code,message}` 而非 `{error:{code,message}}`），fallback 到 `INTERNAL_ERROR`。已修，所有抛错统一走 `BadRequestException({ error: {...} })` / `NotFoundException({ error: {...} })`
- 按钮 "☆/★ 仅置顶" 在 active 时还显示 `★ 仅置顶`（视觉上要先看图标，符合预期但体验上可优化为"显示置顶"+激活态切换"全部"）

**M7.2 未完成的（继续往后留）**：
- AI inspire 候选弹层 → "收藏到灵感库"按钮（联动）—— 跨模块改 M2.5 InspireCandidatesPopover，留 V1 后再做
- AI continue 时把 MaterialItem 作为低权重 context 注入 worker prompt——需要重写 `inspire-context.ts` 加入 materials 拉取 + 在 system prompt 里"风格参考素材"。同样留 V1 后
- 多模态字段（image url）—— 当前 schema 只有 text，未来扩 `mediaUrl / mediaType` 字段即可，无破坏性

### M7.3 工作台创作工具（2026-04-30 完成）

把 Dashboard「创作工具」4 张卡做成真实可用的 AI 工具：灵感生成器 / 设定生成器 / 大纲生成器 / 角色生成器。采用 C 方案：轻量工具同步执行，不走 BullMQ / SSE，前端 modal spinner 等一次性 JSON 输出。

**后端：**
- shared 扩 `AITaskType`：`tool_inspire_seeds / tool_outline_gen / tool_world_batch / tool_character_batch`，新增 `tools` 配额 category；Tool DTO / Output 类型全部放在 `ai-task-types.ts`
- quota：`tools` 默认配额 free 20/day、pro 200/day、team 1000/day；`mapDbCategoryToAICategory("tools") -> "tools"`；Settings 用量面板自动显示
- API 新增 `ToolsModule`：
 - `POST /tools/inspire_seeds` body `{ genre?, tone?, keywords?, count? }` → 3-8 条 logline（可收藏到灵感库）
 - `POST /tools/outline_gen` body `{ workId, volumeCount?, chaptersPerVolume?, hint? }` → 基于作品五字段 + 已有章节，生成多卷多章大纲
 - `POST /tools/world_batch` body `{ genre?, theme?, count?, categories? }` → 4-12 条 WorldEntry 草稿
 - `POST /tools/character_batch` body `{ genre?, hint?, composition? }` → 多角色 Character 草稿
- API 端新增轻量 `ToolsLLMClient`（只支持非流式 chat + json_schema；provider 不支持 json_schema 时 fallback 到 text + zod 校验），不依赖 worker 进程
- 真实 LLM 偶尔会省略 / 换名大纲字段（如 `volumeTitle / summary`），`ToolsService.normalizeToolOutput()` 会在 zod 前做一层非破坏性规范化，并在 schema 失败时自动反馈重试一次
- 同步执行也会落 `AITask` 行：`category="tools"`、status running→succeeded/failed、记录 input/output/tokens/cost，`/ai-history` 可见；single 模式不计 quota，saas 成功后 `QuotaService.recordUsage()`

**前端：**
- `apiTools` 客户端接 4 个 endpoint
- 新增 `components/tools/ToolsHost.tsx`：统一承载 4 个 modal + 结果面板
 - 灵感生成器：题材 / 调性 / 关键词 / 数量 → logline 卡片；支持复制、单条收藏到 `/inspire`（`apiInspirations.create({ source:"ai" })`）
 - 大纲生成器：选择作品 / 卷数 / 每卷章节数 / hint → 卷章列表；支持串行 `apiChapters.create` 导入到作品，并把本章冲突写入 summary
 - 设定生成器：选择作品 / 题材 / 主题 / 数量 → 规则列表；支持多选导入为 `WorldEntry`
 - 角色生成器：选择作品 / 题材 / hint / 角色坐标 → 角色卡列表；支持多选导入为 `Character`
- Dashboard 4 张工具卡直接打开对应 modal；`/world?work=` 与 `/characters?work=` 左栏也新增「AI 批量生成」入口，复用同一套 ToolsHost
- 顺手修 `/ai-history` 详情页 `detail.error` 的 `unknown -> ReactNode` 类型问题（整体前端 `tsc` 才能过）

**验证：**
- `pnpm build:shared` ✅
- `pnpm --filter @ai-novel/api exec tsc -p tsconfig.json --noEmit` ✅
- `pnpm --filter ai-novel-studio exec tsc -p tsconfig.json --noEmit` ✅
- mock smoke：4 个 `/tools/*` endpoint 均返回 `ToolRunResponse`，并在 `/users/me/ai-tasks` 中落 `tool_* succeeded`

### M7.4 灵感库 / 素材库深度联动（2026-08-29 完成）

三条链路把灵感库 / 素材库接进写作主流程：

- **M7.4a AI 候选一键收藏**：`InspireCandidatesPopover` 每张候选卡悬停出现「☆ 收藏」按钮（saving/done/error 三态），按 `inspire_* → InspirationKind` 映射落库（source=`ai`，workId=当前作品），`toInspirationDraft()` 把结构化候选拼成 title（≤40 字）+ content；Editor 把 `workId` 透传给弹层
- **M7.4b 选区收藏**：BubbleMenu（选区 ≥ 5 字）新增「收藏 ▾」下拉，4 个选项 = 存为灵感（kind=`custom`, source=`selection`）/ 素材·场景 / 素材·道具 / 素材·台词；`ChapterEditor` 加 `onCollectSelection(target)` prop，Editor 里取 `doc.textBetween(sel)` 前 20 字做 title 落库
- **M7.4c continue 注入素材**：`WriteContextDTO` 加可选 `materials` 字段；worker `write-context.ts` 拉「本作品 + 全局」素材（pinned → usageCount → updatedAt 排序，cap 3，content 截 200 字），注入 continue_* prompt 的「作者的素材库（仅供笔法与氛围参考，禁止照抄原句）」段；**注入即 `usageCount +1`**（fire-and-forget updateMany）；API 端 `ContextBuilderService.build` 同步返回 materials（仅展示不计数），RightPanel 上下文 Tab 新增「风格素材」节
- **顺手修的真 bug**：Editor「章节切换时关弹层/重置编辑态」的 effect 依赖整个 `chapter` 对象——自动保存成功后 WriteShell 刷新 detail 引用（version+1）会把 inspire 弹层误关。拆成两个 effect：字数同步依赖 `[chapter]`，关弹层/编辑态只依赖 `[chapter?.id]`
- E2E（真 DeepSeek + 浏览器）：素材落库 → `GET /chapters/:id/context` 返回 materials → continue 任务成功 → usageCount 0→1；inspire_event 弹层 5 候选 → 点收藏 → `kind=event/source=ai` 落库；选区「存为灵感」→ `custom/selection` 落库

### M7.5 ⌘K 全局搜索（2026-08-29 完成）

- 后端新增 `SearchModule`：`GET /search?q=` 并行 4 类 ILIKE（Prisma contains/insensitive），各 cap 5：Work(title/tags) / Chapter(title/**plainText 全文**，命中返回前后 30 字 snippet) / Character(name/aliases/intro) / WorldEntry(title/summary)；命中作品的字数走 chapter groupBy 聚合（同 works.service 模式）；空 q 返回全空。数据量大后切 pg_trgm，接口形状不变
- shared 加 `GlobalSearchResponse / Search*Hit` 类型；前端 `apiSearch.query()`
- `DesktopShell.CommandPalette`：q 为空 = 原行为（作品列表 + 跳转命令）；q 非空 = 300ms 防抖调 `/search`，渲染 作品/章节/角色/世界设定 四组命中 + 匹配的跳转命令；章节命中跳 `/write?work=&chapter=`，角色/设定跳对应 L2 页；键盘导航索引跨组连续；footer 显示"N 个结果 · M 个命令 / 搜索中…"

### 生产构建与 Docker 单机部署（2026-08-29 完成）

**修掉的生产构建 blocker**（dev 模式从未暴露）：
- `useSearchParams()` 缺 Suspense 边界 → `next build` 静态预渲染直接失败。修法：`(work)/layout.tsx` 整层包 `<Suspense fallback={null}>`（TopBar/SubNav/全部子页一次解决）；`login/page.tsx` 单独包一层
- `font-size.ts` 幽灵依赖 `@tiptap/core`（本机偶然可解析，容器内严格安装必挂）→ 显式加进 `ai-novel-studio/package.json`
- OAuth 跳转 `new URL(相对路径)` 会抛 TypeError → 加 `window.location.origin` 作 base（绝对 URL 时自动忽略，双兼容）
- 本机 `tsconfig.tsbuildinfo` 被 COPY 进镜像 → 容器内 tsc 增量误判"无需 emit"，dist 只有 .d.ts 没有 .js → `.dockerignore` + `.gitignore` 加 `**/*.tsbuildinfo`
- bookworm-slim 无 openssl → Prisma 平台检测 fallback 到 openssl-1.1.x，运行时要 3.0.x → schema.prisma `binaryTargets = ["native", "linux-arm64-openssl-3.0.x", "debian-openssl-3.0.x"]`（arm64 + x64 双架构）+ base 镜像装 openssl

**部署形态**（讨论.md §11.1）：
- `Dockerfile` 多 target 共享 deps/build 层：`api`（完整 workspace + entrypoint 内 `prisma migrate deploy` → 可选 `SEED_DEMO=1` 幂等种子 → `node dist/main.js`）/ `worker`（+fonts-noto-cjk，PDF 中文字体，`pickCjkFont` 已含该路径）/ `web`（Next standalone，`outputFileTracingRoot` 指 monorepo 根）
- `docker-compose.prod.yml`：postgres(pgvector:pg16) + redis + api + worker + web + caddy 六服务；healthcheck 链 pg/redis → api(healthy = migrate 完成) → worker；`exports_data` 卷挂 api 与 worker 的 `/data/exports`（worker 写绝对路径进 DB，api 按路径直读）；Caddy `:80` 把 `/api/*` 反代 api:4000、其余 web:3000，前端构建时 `NEXT_PUBLIC_API_BASE_URL=/api/v1` 同源相对路径（fetch/EventSource 均兼容）
- 使用：`cp deploy/env.production.example .env` → `docker compose -f docker-compose.prod.yml up -d --build` → 打开 `http://localhost:8080`（HTTP_PORT 可改）
- 冒烟已过：migrate 12 个全应用、seed 灌入星陨之时(65,229 字)、健康检查 200、首页渲染、mock continue 任务 succeeded、txt 导出 succeeded + 跨容器下载 200

### 全业务线 E2E 测试与断层修复（2026-08-29 下午）

按 8 条业务线 + 4 个特查点共 50 条用例做了全链路测试（A 创作流 / B 写作章节 / C 编辑器 AI / D 摘要体检 / E 导出通知设置 / F L1 聚合 / G 工具 / H 浏览器抽查；真 DeepSeek 抽代表场景）。**46 条一次通过**，发现 6 个真断层并全部修复：

1. **ErrorFilter 吞业务错误码**：`onboarding / characters / sse.controller` 等多处用平铺 `{ code, message }` 抛异常，而 filter 只认 `{ error: { code } }` 包裹 → 409/404 全变 `INTERNAL_ERROR`。修：`error.filter.ts` else 分支兼容平铺格式（一处改动救活所有历史写法）
2. **AI 调用数从不进 UsageDaily**：worker 任务成功只累 UserQuota（配额），dashboard「今日 AI」与 /stats aiCalls 曲线永远是 0（只有 seed 假数据）。修：worker `quotaUsageService.record` 与 api `QuotaService.recordUsage` 同口径 upsert `UsageDaily.aiCalls`；且统计与配额拆开——统计 single/saas 都记，配额仅 saas
3. **任务取消是假的**：API 写 redis `ai:cancel:{id}` 标记但 worker 从不读，running 任务照跑到 succeeded。修：新增 `cancel-flag.ts`（1s 节流查 redis + `TaskCancelledError`）；`processAITaskJob` 入口拦截排队任务；`stream-throttle.push` 中断流式任务；两个流式 processor catch 分流到 `markCancelled` + `task_cancelled` 事件。**根因深一层**：`chatStream` 的 `onDelta` 是 fire-and-forget（`(delta)=>void` 不 await），回调里抛的异常全变 unhandledRejection——已改为 `await onDelta(piece)`（llm-client + mock 两处），顺带修复背压
4. **seed 演示数据字数造假**：24 章 wordCount 写死 2840-3410 但正文只有一句 summary（contentJson=NULL），txt 导出只有 1966B、统计与内容当场穿帮。修：seed 加 `buildChapterProse`（按章 summary 展开 + 12 句库错位轮换，每章 200-400 字），wordCount 改为真实统计；存量库跑 `pnpm seed` 自动回填（backfilled prose: 22）
5. **tools 真 LLM 必挂**：M7.3 只用 mock 验证过；DeepSeek 常不按 `{ items: [...] }` 包裹（直接给数组/别名键）→ `inspire_seeds` 连续 `TOOL_OUTPUT_INVALID`。修：`normalizeToolOutput` 从只管 outline_gen 扩到 4 个 kind 全覆盖（根级数组包裹 + loglines/entries/list 等别名归一）；顺带 `keywords` 传字符串时宽容 split（之前直接 500）
6. **Step 5 标题候选是硬编码假数据**：AI 生成的 5 个标题只有第 1 个被预填输入框，候选 chips 显示写死的「破晓之刃」等。修：`Step5` 组件接 `generatedTitles` prop，AI 标题优先、生成失败才回退静态建议

测试中同时确认的**非断层**：章节 `number` 中插不重排（代码注释明示的设计：number=稳定章号 / order=显示序）；onboarding PATCH 拒绝未知字段（ValidationPipe forbidNonWhitelisted，前端字段本就正确）；`report_pdf` 无体检报告时失败并带 `REPORT_NOT_FOUND`（合理业务错）；single 模式 register 返 503 `AUTH_NOT_AVAILABLE`；草稿刷新恢复正常（step + 字段 + 生成状态全恢复）。

测试期间顺手验证的完整链路：onboarding 5 步 UI（Step2 五字段 ≥3 必填 → Step4 真 LLM 生成 5 卡 SSE → Step5 AI 标题 → commit 跳写作页）；乐观锁 409 带 current/sent；回收站 软删→列表→恢复→`?hard=true` 硬删；SSE `Last-Event-ID` 重放 16 事件 id 单调；60s 防抖自动 summary；手改 summary 的 AI 不覆盖保护；单章 check 的 contentHash 缓存；analyze 5min 防抖；5 格式导出 + 跨容器下载；通知 read-all；配额面板；ai-history rerun/hide；人物库 compare/clone；世界观模板 打包→应用→删除；⌘K 四组命中。

### 工程质量测试 · 第二轮（2026-08-29 下午，边界/并发/安全/一致性/性能）

在功能主链路（上一轮 50 用例）之外按测试工程矩阵补测 30 条：T1 边界与异常输入 / T2 并发竞态 / T3 安全 / T4 数据一致性级联 / T5 性能冒烟 / T6 前端错误态。发现并修复 **9 个缺陷**：

1. **正文 body 超 100KB 直接 500**（Express json 默认限制）：单章 2 万字+的 ProseMirror JSON 必撞。修：`main.ts` `bodyParser:false` + 手挂 `json({ limit: "10mb" })`；超限由 filter 映射 413 `PAYLOAD_TOO_LARGE`（新错误码）；非法 JSON body 归一 400 `VALIDATION_FAILED`。实测 5.1 万字单章保存 153ms
2. **乐观锁 TOCTOU**：`update` 是"先读比对 version 再写"，5 并发同 version 全部成功。修：落库改 `updateMany({ where: { id, version } })` CAS，count=0 再区分 404/409。复测恰 1 成功 4 冲突
3. **commit 幂等被并发击穿**：5 并发 commit 建出 5 个重复 Work。修：事务外原子抢占 `committedAt`（条件 updateMany），输家轮询等赢家的 workId 按幂等语义返回；事务失败回滚抢占标记。复测 5 并发全部拿到同一 workId
4. **并发建章 number 大量重复**（10 并发重复 8 个，READ COMMITTED 下 max+1 竞态）。修：建章事务开头 `SELECT ... FOR UPDATE` 锁 Work 行串行化。复测 10 并发 number 严格连续
5. **删除作品功能整体缺失**：schema 有 `deletedAt`、列表有过滤，但无 API、Dashboard/works 页「更多操作」按钮是空壳。修：`DELETE /works/:id` 软删（幂等）+ 新组件 `WorkCardMenu`（下拉 + 二次确认）接入 Dashboard 卡片/表格、works 页 grid/list 四处
6. **软删作品的章节仍可直链访问**、还会出现在回收站。修：chapters 的 detail/update/owner 断言/软删/trash 查询统一加 `work: { deletedAt: null }`
7. **Prisma 错误透传源码路径**（NUL 字节等触发 500，响应体含 `/Users/.../src/...` 调用栈）。修：filter 对 `PrismaClient*` 错误归一（P2025→404 / P2002→409 / 其余→400），message 通用化，完整错误只进日志
8. **LIKE 通配符未转义**：搜索 `%` 匹配全库。修：`common/like-escape.ts`，search / inspirations / materials 三处 contains 统一转义
9. **前后端契约不一致**：章节标题后端上限 60、前端 `maxLength=120`（61-120 字自动保存必 400 死循环）→ 前端对齐 60；纯空格标题被原样入库 → service 层 trim 后为空则忽略；AI 任务 `selection.from` 负数被接受（slice 负语义错乱）→ 入队校验拒绝

**确认为设计/合理行为（非缺陷）**：删非空卷 = 章节自动迁移相邻卷（`migratedChapters` 返回值）；垃圾 cursor 宽容返回空列表；长 summary 无硬上限（ContextBuilder 预算截断兜底）；`report_pdf` 无报告失败带明确 errorCode；epub 导出对 XSS 标题正确转义（`&lt;script&gt;`）；路径遍历/SQL 注入/SSE 越权全部安全；性能冒烟全绿（核心接口 <15ms、51k 字章节 context 13ms、20 并发 p95 64ms）。

**已知限制（记录不修）**：AI 任务入队去重（同 chapter+type pending）是尽力语义非原子，双击可产生重复任务——前端按钮运行中 disabled 已兜底；硬删章节要求先软删（回收站语义，`?hard=true` 直接对未删章节无效）。

### M3 遗留补全：「本章相关人物 / 世界规则」真实提取（2026-08-29 傍晚）

用户发现右栏「上下文」的"本章相关人物"切章不变。根因：`CharacterAppearance` / `WorldEntryChapter` 两张关联表**从 M1 起就没有任何生产方**（M3 路线图规划的"异步提取"一直没实现），ContextBuilder 永远走兜底（hero/heroine/villain 前 3 + pinned 规则），所以每章显示一样。

补全方案（零 LLM 成本的文本匹配）：
- 新增 `apps/api/src/modules/chapters/chapter-links.ts` `refreshChapterLinks()`：角色按 `name + aliases`、规则按 `WorldEntry.title` 在 plainText 里做 includes 匹配（长度 <2 的名字不参与，防单字误匹配），`CharacterAppearance.count` = 出现次数；规则关联写 `source="auto"`，删除重建时保留 `manual`
- 触发点 ①：保存正文（plainTextChanged）时 fire-and-forget；触发点 ②：`GET /chapters/:id/context` 惰性回填（appearance 为空且正文 >30 字时同步补一次，存量章节第一次查看即生效）
- `WriteContextDTO` 加 `charactersFallback?: boolean`：正文确实没识别到角色时仍兜底返回主要角色（AI 续写 prompt 需要角色卡），但展示端把标题从"本章出场人物"换成"主要人物"并说明，不再冒充"本章相关"
- 连带受益：worker 端 continue 任务的角色/规则注入、RightPanel 人物 Tab"本章相关"筛选、设定 Tab"本章相关"segment、人物库 appearances 统计，全部从"永远兜底"变为真实数据
- E2E：存量三章作品逐章验证，出场角色随章节变化（第 3 章只识别到"夜渊"——正文里主角只以简称"无痕"出现）

**已知限制**：纯文本匹配认全名与别名，不认简称/代词（第一人称 POV 章节尤其如此）。缓解：在角色卡 `aliases` 里补常用简称（如给"夜无痕"加"无痕"）即可命中；未来可在 chapter_digest LLM 任务里顺带输出出场角色做精确提取。

### 功能审计全量修复（2026-08-29 晚）

按 `功能审计.md` 的 P0/P0.5/P1/P2 + 留档项一次性补齐"动作层"。分 9 批（B1-B9）实施，每批 tsc + 冒烟：

**B1 假按钮清理**：Dashboard「我的小说」视图切换接真（grid 卡片/list 表格）；「更多工具」空链移除；TopBar「通知设置」移除、「升级」改为"Pro 即将开放"文本、UserMenu「关于」接 AboutDialog、未实现的 5 个灰禁菜单项删除（数据备份改接真下载）；登录页忘记密码从"假发送成功"改为诚实的"功能开发中"说明；/analyze 问题行接真动作（展开 detail/fix + 章节 chip 跳写作页 + ✓ 标已解决，chapterRefs 从裸 id 改为"第N章 标题"）；/outline 卷视图时间线圆点包 Link 跳写作页。

**B2 右栏动作层（A.1 需求补全）**：
- 人物 Tab：卡片展开态加三按钮——查看详情（跳 `/characters?work=&active=`，characters 页新增 active 参数支持）/ 插入正文（`onInsertText` 管道：WriteShell 把 tiptap 实例的 insertContent 传给 RightPanel）/ 查一致性（inline 拉 scope=character issues 过滤 scopeId 显示）；底部灰禁「新建人物」改为真跳转
- 设定 Tab：segment「置顶」恢复为需求的「禁忌」（forbidden 字段全链路打通：schema 已有 → shared/DTO/service 暴露）；卡片加「插入引用」；禁忌卡红描边+红 chip；底部「打开世界观」disabled → Link
- 上下文 Tab：世界规则加「查看全部 →」；伏笔条目显示 plantedAt 章节定位（可跳转）+ hover「回收 ✓」（PATCH status=resolved）
- AI 工具 Tab：加「生成本章梗概」（新端点 `POST /chapters/:id/summarize` 复用 chapter_summary；结果卡可二次确认「设为本章目标」）+「提取本章伏笔」（见 B8）+ 底部「查看全部 AI 任务历史 →」

**B3 章节排序（C1.4）**：`POST /chapters/:id/move { direction }` 同卷相邻交换 order（事务 + Work 行锁防并发）；Sidebar「章节排序」按钮进入排序模式，章节旁 ↑↓，完成后退出。

**B4 有数据未展示**：`GET /characters/:id/appearances`（按章 order 排序 + count）+ /characters 右栏「出场记录」真数据（含出场章数、×次数、状态、跳转）；ChapterSummary 加 `conflictScore/excitementScore`，/outline 章卡显示 ⚡冲突 ★爽点；/world 条目卡禁忌红描边 + 编辑弹窗加「禁忌」toggle。

**B5 数据备份**：`GET /backup/export` 全量 JSON 下载（works/volumes/chapters 含正文/characters/relations/worldEntries/foreshadows/inspirations/materials/settings，文件名带日期）；UserMenu「数据备份」与 Settings「数据」Tab 都接真下载。

**B6 人物关系图（C4.3-C4.5）**：`CharacterRelation` CRUD（`GET/POST /works/:workId/relations`、`DELETE /relations/:id`，自连 400、跨作品角色 404）；新组件 `RelationGraph.tsx`：SVG 圆形布局（主角圆心、其余圆周）、边按 6 类关系配色、实线=已发生/虚线=暗线、边中点 label、hover 联动；添加关系表单（双角色 Select + 类型 datalist + 暗线 checkbox）+ 关系列表删除。/compose 中栏整体替换（过时的"M2 RelationGraph 将接入"文案删除）。

**B7 可视化补全**：右栏上下文 Tab 新增「写作数据」区块（全书字数 + 近 40 章字数 SVG 柱状图、当前章高亮、「更多分析 →」）；/analyze 新增「冲突密度热力」（每格一章 4 档红色系，点击跳章）与「爽点分布」散点图（SVG，点击跳章）。

**B8 两个新 AI 任务**（type 在 D3 全表早已预留，一直未实现）：
- `extract_hooks`：chapter-builders 加 builder+schema（2-5 条候选伏笔，避开已有伏笔），worker CHAPTER_TYPES 分支（不写回 chapter，hooks 留在 task output）；`POST /chapters/:id/extract-hooks`；AI 工具 Tab 勾选候选 → 批量 `POST /foreshadows`（**plantedAt=当前章 id**，与伏笔章节定位闭环）。实测出"三十年不灭的灯★3"级别的候选
- `continue_variants`：continue-builders 加 JSON builder（恰 3 个走向，direction+text 120-200 字），worker 非流式分支走 runJsonLLMWithRetry；EditorAITaskType/入队白名单加入（category=paragraph_gen 自动归入）；编辑器「续写」Tab 第 3 卡换回需求的「多版本续写」，输出复用 InspireCandidatesPopover（新增 continue_variants kind：走向+正文渲染、插入取 text、收藏为 custom）。实测 3 走向（亡魂索命/师父遗音现/灯底封印开）

**B9 灵感库 status 体系 + 杂项**：
- migration `inspiration_status`：`status(unused|used|archived)` + `usedInChapterIds[]`；shared/DTO/service/controller 全链路；`POST /inspirations/:id/mark-used { chapterId }`
- onboarding commit 事务内把**未选中的 AI 标题候选**自动归档灵感库（kind=opening, source=ai, status=unused）——C.1.6 验收标准落地
- 右栏上下文 Tab 新增「灵感库」折叠区：本作品灵感 unused 优先，点「插入」→ 光标处插入 + 自动 mark-used
- /inspire 页筛选条加「全部/未用/已用/归档」segment
- 导出范围加「当前卷」（worker 的 volume scope 早已支持，前端补选项，按当前章反查 volumeId）
- 编辑器底部状态栏加「输入速度」（滑动 60s 窗口，字/分钟，切章清零）

全部批次 tsc 全绿；后端冒烟全过（move/appearances/relations/backup 377KB/卷导出/mark-used/extract_hooks/continue_variants 真 LLM）。仍未做：微信 OAuth（ICP）、邮件重置（无邮件服务）、快捷键自定义、JSON 备份导入、A.5 三幕视图。（除微信 OAuth 外已于 2026-12-14 全部补齐，见「完善轮」一节）

### 摘要改为手动生成 + 新鲜度状态机（2026-08-30）

用户反馈"改了正文摘要没变"（实际是 60s 防抖自动生成 + 右栏不刷新导致的感知断层）。改造：

- **移除 60s 自动生成**：`chapters.service` 删掉 `scheduleSummary` 防抖 timer；正文保存不再自动入队 chapter_summary（AI 续写前的 inline 补缺失 summary 兜底保留，只补 null 不覆盖已有）
- **新鲜度状态机**（schema 早有 `summaryHash/digestHash` 字段，worker 写回时已记录）：`ChapterDetail` 新增 `summaryState: none|fresh|stale|manual`，后端按 `summaryHash === contentHash` 计算；`contentHash` 为空（seed 数据从未经编辑器保存）视为 fresh；存量数据一次性 SQL 回填基线
- **编辑器标题栏 `SummaryBadge`**（标题右侧、状态 chip 左边）：none「生成摘要」/ stale 黄「摘要需更新」/ fresh 绿「摘要 ✓」/ manual「摘要·手动」/ running「生成中…」；点击 → `POST /chapters/:id/summarize` → 3s 轮询任务 → 完成后经 `WriteShell.handleRefreshSummary` 只合并摘要字段（**保留 contentJson 引用**，避免触发 ChapterEditor setContent 打断输入）；自动保存刷新 detail 后 stale 状态自然浮现
- **manual 语义修正**：手改摘要（`summaryEditedAt`）只挡自动覆盖；用户主动点「生成」= 放弃手改锁，worker 写回时清空 `summaryEditedAt/digestEditedAt`（运行中竞态保护不变）
- **右栏上下文 Tab**：45s 静默轮询 + 「当前章」区块手动「刷新」按钮（上一轮加的），过时文案"停笔 60s 后自动"全部改为指向标题栏手动生成
- E2E：fresh → 改正文 → stale → 点生成 → fresh + 新摘要（内容对应新正文）；manual → 点生成 → fresh（解锁）；任务 succeeded 平均 5-8s

**第二轮跟进修复（用户实测反馈 3 项）**：
- **光标失焦（历史真 bug）**：ChapterEditor 的 setContent effect 依赖 `initialDoc` 引用 → 每次自动保存回写 contentJson 新引用都整体重置编辑器（光标跳/丢选区/失焦）。改为 `docEpoch` 信号驱动：依赖 `[editor, chapterId, docEpoch]`，initialDoc 用 ref 取值；切章自然触发，冲突「放弃本地」时 WriteShell `setDocEpoch(+1)` 强制重置；自动保存回写不再碰编辑器。实测段落中间插字 → 保存完成 → 光标原位、焦点保持
- **保存响应带新鲜度**：`ChapterSummary.summaryState?` 可选字段，`toSummary` 在 summaryEditedAt/summaryHash/contentHash 三字段齐时计算（update/detail 全行查询带，list 不带）；WriteShell 保存回调合并 → 打字 ~2s 后标题栏按钮实时变黄
- **SummaryBadge 轮询 → SSE**：`GET /ai-tasks/:id/stream` 会 replay 历史事件（任务已完成连上即收终态），EventSource 监听 task_succeeded/failed/cancelled + 90s 超时兜底；完成后 `handleRefreshSummary` 只合并摘要字段（保留 contentJson 引用，零编辑器干扰）
- **摘要幻觉治理**：正文 <30 字时 summarize 返回 400（前端按钮显示灰态「正文太短」双保险）；summary zod min 20→10；prompt 加最高优先级约束「只压缩正文实际信息、长度与信息量成比例、严禁编造」
- **前文摘要过期可见**：`WriteContextDTO.prevSummaries[].stale?`（正文改过且摘要未重生成且非手改），右栏显示黄色「已过期」chip + 灰化摘要文本
- **右栏手动「刷新」按钮移除**（第三轮跟进）：改为 `contextEpoch` 精确信号——WriteShell 在摘要生成完成（`handleRefreshSummary`）时 +1，RightPanel 上下文 Tab 立即静默重拉；45s 轮询保留兜底。SSE 闭环实测：点「摘要需更新」→ 2s 变「摘要 ✓」

### 前端交互反馈全面修复（2026-08-30，用户反馈"AI 点了没反应/导入后列表不更新"）

- **ToolsHost 导入后宿主列表自动刷新**：`useToolsHost` 加 `onImported` 回调，4 个 modal（灵感/大纲/设定/角色）导入成功时触发；/characters /world 页传 `setReloadTick(+1)` → 列表静默重拉（不清列表不闪烁，保持当前选中/分类）；大纲导入加实时进度「导入中… N/总数」，部分失败也触发刷新；导入成功绿色提示加「前往查看 →」链接（Dashboard 打开场景可直达）
- **右栏 AI 工具 4 按钮进行中态**：之前点击后仅 50% 透明 + 下方小字，"没反应"感强。抽 `AIToolButton` 组件：active 时标题换进行中文案（「体检中…（约 10 秒）」等）+ 蓝边框 + 旋转 spinner
- **/analyze「立即生成」两个真 bug**：①提交后 `finally setRunning(false)`——按钮立刻恢复，30-60s 任务全程无反馈；②`setTimeout(refresh, 5000)`——任务没跑完就拉一次旧报告，之后永不更新。修：SSE 等 parent 任务终态再刷新，按钮全程「体检中…（约 30-60 秒）」+ spinner
- **`waitForTask` 提为共享工具**（`lib/ai-task-wait.ts`）：RightPanel 4 处 + analyze 页共用，SSE replay 保证任务已完成时连上立即返回
- **确认健康无需改**：people 克隆（busy+toast+reload）、worldview 模板应用（同）、ai-history 重跑/隐藏（busyId+toast+翻页刷新）、编辑弹窗（保存中…）、导出菜单（轮询+自动下载）、onboarding Step4（SSE 5 卡）

**角色生成器两处修复（2026-08-30）**：
- **schema 与 UI 自相矛盾**：`tool_character_batch` zod cap 8，但 UI 角色坐标默认就是 14 个 → LLM 老实生成 14 个反被 zod 拒（`too_big`）。修：schema max 8→20、maxTokens 3500→6000；service 端总数 >20 时 400（防 LLM 白跑）；前端总数超限禁用提交按钮。真 DeepSeek 复现用户场景：14 角色（1/2/2/2/2/5）一次通过，roleType 分布严格符合坐标
- **数字输入框 0 删不掉**：受控 number input 在 onChange 里 `Number("") || 0` 把清空立即打回 "0"。修：composition state 改存字符串（空串合法），提交/合计时 parseInt，onBlur 空串归一 "0"。此模式适用于所有受控数字输入框

LLM 生成的章节派生信息盘点（本次统一梳理）：summary（标题栏手动 + 状态机）/ digest（体检编排自动补，含 stale 重补，`digestHash` 同机制）/ chapter_check 体检指标（右栏手动，`analyzedHash` 缓存）/ extract_hooks 伏笔候选（右栏手动，不落 chapter 字段）。

### 场景层三项收尾：POV 一致性 / 时间线检查 / AI 建议分场（2026-08-30）

场景层落地后，`Scene.povCharacterId` 和 `Scene.storyTime` 两个字段一直没有消费方（存了没人读），
存量章节也全是"一章一场"没人会手动去补分隔符。这三项把它们接上。

**1. POV 接入 `consistency_character`**
- `ConsistencyCharacterCtx.povScenes`：该角色担任视角人物的场次（cap 12，各截 400 字）
- prompt 只在有 POV 场次时才追加「视角越界」段（category=`pov_break`，level ≥ mid），
  规则收敛为三条可判定的硬伤：知道了别处同时发生的事 / 叙述钻进别人脑子 / 说得出没见过的细节
- 非 POV 场次明确豁免——那些场里他只是被描写的对象

**2. 新增 `timeline_check` leaf**
- 时间和地点是**场级**属性，场景层之前根本做不了这件事（章级只有一个笼统 digest）
- `loadTimelineCheckCtx` 按 `(volume.order, chapter.order, scene.order)` 拉全书场序（cap 200，各截 200 字）
- 编排里排在 pacing/core 之后，`scope="timeline"` / `scopeId=workId`；
  **只在 `sceneCount > chapterCount` 时才跑**——每章一场时时间地点基本全是空的，模型只能看到一串"未标"，纯烧钱
- 提示词经过双向校准（见下），三类硬伤：时间倒错 / 时间矛盾 / 空间瞬移

**3. `suggest_scenes` 任务 + 前端确认插入**
- worker builder 输出 `{ scenes: [{ title, location, storyTime, goal, anchorText }] }`，
  `anchorText` = 该场第一段的开头原文（模型给不出文档位置，只能给锚点句）
- `loadChapterContext` 加 `fullText` 选项：这个任务必须看全文。默认的头 60% + 尾 40% 截断会让模型
  漏掉中段换场，而且省略号会切出无法匹配的锚点。`FULLTEXT_MAX_CHARS=16000` 兜底
- `POST /chapters/:id/suggest-scenes`（正文 < 300 字直接 400，太短的章本来就是一场）
- 前端 `SceneList` 只在"本章还没分过场"时给入口，两段式：先出候选让作者过目，确认后才动正文。
  不做一键自动切——AI 判错会把一场戏拦腰砍断，撤销比自己插一遍还麻烦

**踩到并修掉的三个真问题：**
- **锚点常落在段落中间**：真实数据里一个自然段动辄两千字，换场就发生在段中。原先"在段落前插分隔符"
  会把前半段错划给上一场。改为 `normalizeAnchor` 返回归一化串→原串的下标映射，
  算出段内偏移后先 `tr.split(docPos)` 再插——归一化只用于容忍标点差异，位置仍落在原文精确偏移上
- **`syncScenes` 是 fire-and-forget**：保存响应回来时 Scene 行还没建出来，
  紧接着 list 会拿到切场前那一条，把所有元信息糊到第一场上（实测复现）。
  应用分场后改为轮询等场数到位（10 × 300ms）再写元信息
- **枚举各抄了一份**：`analyze-builders.ts` 里有一份硬编码的 `ISSUE_CATEGORIES`，
  加 `timeline_break` 时只改了 shared。结果模型给出正确 category 被 zod 打回，
  反馈式重试时被迫改填 `rule_break`——分类全错还看不出来（重试机制把 bug 藏住了）。
  已改为从 `@ai-novel/shared` 导入，`CONSISTENCY_ISSUES_SHAPE` 里的字段说明也由枚举拼出来

**提示词校准（真实 DeepSeek，负对照 + 正对照双向跑）：**
第一版 `timeline_check` 在真实数据上报了 3 条，全是误报——把"傍晚没下雨、入夜下起雨"当成时间矛盾，
把"隔了一天的旅途没写赶路过程"当成空间瞬移。这类噪音几次之后作者就再也不看这一栏了。
收紧后：时间矛盾必须是对**同一时刻**的回溯性冲突（天气随时间自然变化不算）；
空间瞬移必须**先算时间差**，差了几个时辰以上默认赶得到；显式禁止报"缺少过渡描写"（那是节奏问题）。
- `timeline_check`：负对照（雨/晴矛盾 + 半天跨两千里 + 时间倒退）3/3 抓到，正对照 0 条 ✓
- `pov_break`：负对照（钻进沈娘子内心 + 知道县丞书房对话）2 条抓到，正对照（规矩的限知视角）0 条 ✓
- `suggest_scenes`：《血脉之诺》第 1 章切出 3 场（519/885/403 字），锚点全部逐字存在于正文，
  切分边界经数值模拟逐场校验；全文体检里 `timeline_check` 子任务正常入库

### 试用回归修复：体检可信度 + 续写可控性（2026-08-30 深夜）

把产品当成自己的小说完整用了一遍（工作台 → 写作页 → 续写 → 体检 → 新建向导），
按发现的问题严重度排序修了五组。

**1. 综合健康度永远是 0（最严重）**
- 旧算式 `85 - (high×8 + mid×3 + low×1) + core/5`，扣分不除以篇幅 →
  25 章 66 条问题扣 162 分，夹到 0；修掉 20 条中等问题**还是 0**。
  一个既不反映现状、也不响应改进的数字，作者看两次就不看了；书越长越必然归零。
- 改成按**每章密度**算：`issueScore = 100 - min(60, (扣分/章数) × 8)`，
  内核保真单独占 25% 权重。扣分封顶 60 保证有 40 分的底——0 分传达不了任何信息。
- 曲线实测：本书 0 → 54；修掉 20 条中等问题 → 69（能感知到进步）；
  100 章长篇每章 1 个中等问题 76（旧算法必然 0）；零问题 96。

**2. 体检产出 66 条问题，是噪音不是帮助**
- 25 章的书 66 条，七成集中在 `excitement_lack`(24) + `goal_unclear`(22)，
  15 条标题**逐字重复**。清完要点 66 次，没有批量操作。
- 三层处理：
  - **提示词**：正文 < 800 字的短章不报 `pacing_low / excitement_lack / dialog_overflow`
    （300 字过场戏"缺爽点"是必然成立的废话）；**绝对禁止**因为「本章目标」字段没填而报 issue。
  - **落库硬过滤**（`analyze-writer.dropNoiseIssues`）：提示词是建议、代码才是保证。
    `MISSING_GOAL_RE` 认模型换着法说的同一件事（目标未设定 / 未明确设定 / 无明确目标 /
    未设定具体可量化的目标），模式取自线上真实攒出来的标题。
  - **前端归组**：`groupIssues` 按 (level, category, title) 归组，一行 + `×N` 徽标，
    ✓ 一次清掉整组；章节 chip 合并去重后按章号排序。
- **踩到的坑**：第一版把 `goal_unclear` 也放进了"短章豁免"名单，用真实标题做的用例
  当场抓出误伤——"全章读不出主角在追求什么"是真判断，短而无方向恰恰值得提醒。
  改为长度只 gate **密度**类判定，字段没填由正则单独处理。
- 重跑实测：66 → 8 条，且 8 条全是跨章结构问题（core_drift 3 / foreshadow_lost 3 / pacing_low 2），
  零重复标题；综合分 0 → 76。

**3. 续写不跟随原文引号风格**
- `style-guard` 里写死了"对话用全角双引号"，全书用「」的作者每续写一段就多一处混排，
  发布前得全文替换。实测本书正文 78 处「」，AI 输出全是 ""。
- `punctuationRules(style)` / `proseGuard(style)` 改为按风格出规则，continue / rewrite / polish
  三家共用；`detectQuoteStyle()` 数票。
- **按全书统计而不是当前章**（`services/quote-style.ts`，SQL 下推 + 5 分钟缓存）：
  AI 只要往某一章插过一段别的引号，那一章就翻盘，下次续写跟着错的走，越跑越偏。
  实测本章已被污染成 curly，全书票数 78:17 仍正确判定 corner。
- 真实 DeepSeek 验证：对话续写 390 字，直角引号 22 个、弯引号 0 个。

**4. 续写直接落正文，没有接受/放弃**
- 生成完就在文档里了（338 → 518 字），不满意只能 ⌘Z，而流式插入会产生几十个
  transaction，撤不干净也撤过头，作者不敢按。
- `streaming-insert` 增加 `range()` / `discard()`：起点用 assoc=-1、终点 assoc=1
  夹出区间，两端都随文档变化平移，作者在别处继续打字也不会删错位置。
- 状态栏出「已写入 N 字 · 重写一次 / 丢弃这段」，窗口从 3s 放宽到 12s
  （3 秒读不完 200 字）；作者一动笔即收起——那时 AI 写的和自己改的已经分不开了。

**5. 文案与计数糙点**
- **章号渲染两遍**：标题自带"第二十三章"，前端又拼一次 → 「第23章 · 第二十三章 · 走廊尽头」。
  新增 `lib/chapter-label.ts`，`chapterTitleBody()` 摘掉标题自带的章号前缀
  （认阿拉伯与中文数字 + 章/回/节），4 处渲染统一走 `chapterLabel()`。
- **卷进度分子分母不同口径**：「21/60章」= 已完成/计划，而"已经写了 25 章"这个
  最有用的数字反而没露面。改为「已写/计划」，完成数放进 hint。
- **输入速度把 AI 写的算成手速**：显示 278 字/分而作者一个键没敲。
  新增 `lib/ai-write-meter.ts` 模块级计数器（两条 AI 插入路径都走 `createStreamingInserter`，
  一处埋点全覆盖），速度采样点记下 AI 累计字数，算增量时减掉。
- **默认目标字数**：onboarding 用 50 万、works.create 用 20 万，两处各写各的。
  50 万是完本长篇的体量，新书写到三千字进度条显示 0%，几个月不动。
  统一收敛到 `shared.DEFAULT_TARGET_WORDS = 100_000`（这类常量分头写就是今天
  `ISSUE_CATEGORIES` 那个 bug 的同款成因）。
- **伏笔「回收 ✓」无确认**：悬停即现的小按钮 + 不可撤销 = 迟早误点，改为两段式确认。
- **场景区自相矛盾**：写着"本章还没有分场"，下面却列着"第 1 场"。
  改为"目前整章算作一场"。
- **analyze 页新增提示**：「还有 N 章没填本章目标（不算问题）」+ 去大纲补的链接。

**查证后确认不是 bug、没有动的**：
- 分析页"尚未生成报告"——只是加载中截图，报告接口正常返回
- 伏笔"最近一次推进在第 0 章"——`writeForeshadowLost` 早有 `ns.length === 0` 跳过守卫，
  且每轮会把旧 lost issues 标 ai_rerun；库里那两条是 8/29 `syncChapterLinks` 上线前的存量，重跑即自愈
- TopBar hydration 警告——cursor 浏览器扩展注入属性所致，生产不复现（已在文档记过）

### 演示数据重做（2026-08-31）

试用时发现 demo 自己拆自己的台：25 章共 7,497 字（均 300 字/章），
第 20、21 章的摘要几乎逐字相同，正文第一句是「（写作中）王府走廊上的对峙。」这种占位口吻，
而正文里戏份最重的「沈澜」根本不在角色表里（角色表是柳拂衣 / 燕无咎 / 孟婆这一批与故事无关的名字），
于是「本章出场人物」永远只认得出主角一个、「角色活跃度」图表恒空。
新用户打开 demo 看到的就是这个，会直接怀疑产品的识别能力。

**根因**：`seed.ts` 里 `PROSE_BANK` 只有 12 句，按 `(章号×3 + i) % 12` 在 25 章之间错位轮换；
而角色 / 世界设定 / 伏笔 seed **压根不建**，库里那批是历史遗留。

**改法**：内容整体搬到 `apps/api/prisma/demo-novel.ts`，seed 只负责落库。
- 14 章（12 done + 1 writing + 1 draft），每章有自己的地点 / 人物 / 事件 / 钩子，9,683 字，均 692 字/章
- 章标题不带「第N章」前缀（章号由界面拼，标题里再写一遍就是「第23章 · 第二十三章 · …」）
- 6 个角色、5 条世界设定、5 条伏笔，全部与正文对得上；伏笔埋在真正提到它的那一章，
  并**同时写 `ChapterForeshadow` 关联表**——只写 `plantedAt` 的话全书体检算不出间隔，
  会报「已 N 章未推进（最近一次在第 0 章）」
- 对话统一用直角引号「」（全书 254 处），顺带让"续写跟随原文引号风格"在 demo 上就能看出来
- 卷一 targetChapters 60 → 24，配合侧栏「已写/计划」的新口径读作「14/24章」

**`SEED_RESET_DEMO=1`**：默认 `pnpm seed` 仍然保守——只替换作者没碰过的章（`version <= 1`）。
但演示库的 version 常被 AI 任务顶上去，老正文换不掉，所以给一个显式开关做彻底重建
（强制换正文 + 删多余章）。删数据不放在默认路径上。
清理是有条件的：多余章只删 untouched 的，孤儿角色只删 `appearances = 0` 的，
伏笔只删不在 demo 定义里的。

**验证**：重建后 14 章摘要 14 条全不重复；`CharacterAppearance` 从 9 条（只有主角）
涨到 33 条，逐章都对（第 8 章 苏离/老周/苏青黛，第 10 章 苏离/裴九娘/苏青黛…）；
连跑两次 seed 第二次全 0，幂等成立。

**已知未做**：692 字/章仍低于网文 2000-3000 的常规体量，是"能读完的样章"而非足量正文；
`MaterialItem` 里那几条（七星龙渊 / 江湖客栈）是测试期建的用户级素材，与本故事无关，
但素材库本就是跨作品的，没动。

### M7 进阶可视化（2026-12-14 完成，见「完善轮」一节）

- 结构视图（三幕 + 关键节拍 + 张力心电图）、世界观时间线（单作品 / 跨作品），均为自绘 SVG，未引图表库

## V1 占位 / mock 清理（2026-04-30 收尾）

把 V1 demo 化清理后**还**残留的"看似可用但实际假"的部分一并清掉：

- **/compose 张力体检卡** 标题去掉 "(占位)";去掉过时的"M4 接入"提示,改为引导跳 `/analyze` 体检报告
- **/characters 右栏** 接 `apiIssues.listByWork(scope=character, resolved=false)`,选中角色显示对应 issues(level border 染色),无问题显示 ✓;出场记录卡引导跳 `/people` 跨作品人物库
- **/world 右栏** 接 `apiIssues.listByWork(scope=world_entry, resolved=false)`,删 disabled 的"运行全量一致性检查(M4)"按钮,改为 issues 列表 + 跳 `/analyze`
- **TopBar Help 菜单** 之前 5 项 onClick 全是 `setOpen(false)`,现在精简为 3 项:
  - 快捷键速查 → 内置 `ShortcutsDialog` modal,列出全局/写作页真实快捷键(⌘K/esc/⌘S/⌘B/⌘I/⌘Z/⇧⌘Z)
  - 反馈与建议 → `mailto:NEXT_PUBLIC_FEEDBACK_EMAIL`,带版本号 + UA
  - 关于 → 内置 `AboutDialog` modal(版本 + 仓库链接)
  - **删除** "产品文档"和"视频教程"(无内容站点之前不接外链就是误导)
- **Settings 弹窗 → 删整个「AI 模型」Tab**:之前 6 个字段(provider/baseUrl/apiKey/model/temperature/maxContext)能存能加密,但 worker `LLMClient` 和 api `ToolsLLMClient` 都只读 `.env` 的 `LLM_*`,从不查 `UserSettings`,典型"假完成"。
  - **后端彻底删干净**:
    - Prisma migration `20260430143930_drop_user_settings_ai`:DROP COLUMN aiProvider/aiBaseUrl/aiApiKeyEnc/aiModel/aiTemperature/aiMaxContextK
    - shared `UserSettingsDTO / UpdateUserSettingsInput` 删掉这 7 个字段;errors `SETTINGS_API_KEY_INVALID` 删掉
    - api `SettingsService` / `dto.ts` 重写为只剩 5 个写作偏好/外观字段;`cipher.ts` 整个文件删除(AES-256-GCM 加解密 helper 不再需要)
    - .env / .env.example 删 `MASTER_KEY_BASE64`(零引用)
  - **未来要做"用户级 BYOK"** 时重新加 schema + 字段 + Worker 改造,可以参考已删除文件的 git 历史
- **Dead code 清理**:删 `ComingSoon.tsx`(M7.2 之后无人引用) / `RightPanel.PlaceholderTabContent`(已被真 Tab 替换) / `ai-task.processor.ts` 顶部"先用 stub + 占位实现"过时注释

实际效果:从 dashboard → 写作 → /compose / /characters / /world / /analyze 整条主链 0 个"M4 接入""即将上线""占位"字样;Help 菜单 3 项全部有真实交互;Settings 5 个 Tab 全部对应真功能或明确"功能开发中"占位说明。

（Docker Compose 打包发布已于 2026-08-29 完成，见「生产构建与 Docker 单机部署」一节。）

## 完善轮：全场景回归 + 剩余功能补齐（2026-12-14）

仓库此前不是 git 仓库（`ai-novel-studio/` 里只有一个 create-next-app 的空仓库，已移到会话临时目录备份），本轮先 `git init` 提交基线，之后每块功能单独提交。

### 全场景回归发现并修复的问题

- **mock LLM 覆盖不全**：`LLM_MOCK=1` 下 inspire ×7 / continue_variants / extract_hooks / suggest_scenes / timeline_check 全部 `AI_OUTPUT_INVALID`（mock 按 system prompt 关键字匹配，后加的任务都落到 `{mock:true}`）。改为：没有手写样例的 JSON 任务按请求里的 json_schema 自动合成合法数据（`llm/mock.ts synthFromSchema`）。顺手修了「开场设计师」关键字把 onboarding 样例错发给 inspire_openings
- **`/tools/:kind` 入参零校验**：body 直接 `as` 强转，畸形入参（composition 传成对象）500。新增 `tools/dto.ts`，controller 按 kind `plainToInstance + validateSync`，与全局 ValidationPipe 同口径
- **窗口宽 < 1280px 时整个应用只占 62% 高度**：`body { zoom: 0.62 }` 也把 100vh 缩了。根容器加 `.app-root { height: calc(100vh / 0.62) }`
- **体检报告过期无提示**：只检测"新增了章"。现在章数变少、或总字数偏离 15% 以上也提示（演示作品重建后报告还引用不存在的第 15-26 章）
- **演示数据残留**：seed 清理加上「与正文无关的旧世界设定」和「正文换过时的旧报告 / issues」
- **续写接在上一句后面不换段**：`createStreamingInserter.begin({ asNewParagraph })`，光标在非空段末尾时先断段；丢弃时连同断段一起撤销

### 新功能

- **备份导入** `POST /backup/import`（body 上限 200mb，单独挂 parser）：以副本导入——全部换新 id；章节 JSON 里 `sceneBreak.attrs.sceneId` 一并重写（Scene.id 是全局主键）；伏笔 plantedAt/resolvedAt、角色关系、场景 POV、灵感 usedInChapterIds 全部重映射；全局灵感/素材按 (kind,title,content) 去重；设置仅在当前账号没有设置时套用；回收站内容不导入。导出升到 v2（加 scenes / chapterForeshadows），导入兼容 v1。设置 → 数据 Tab 选文件 → 预览 → 导入
- **作品永久删除** `DELETE /works/:id?hard=true`：仅限回收站内作品（否则 409 `WORK_NOT_IN_TRASH`），回收站页按钮需手输书名确认。绑定作品的灵感/素材外键 SetNull 保留为全局条目；AITask 无外键，成本统计保留
- **世界观模板重复应用去重**：目标作品已有同分类同名条目则跳过，响应新增 `skippedTitles`
- **字数口径 `wordCountMode` 真正生效**：枚举统一为 `cjk_strict | char`（旧 `mixed` 迁移归位）；服务端保存/场景同步按用户口径计数（`common/word-count-mode.ts`，60s 缓存）；切换口径立即重算该用户全部章节与场景；编辑器实时字数跟随（`setLiveWordCountMode`）
- **角色弧线追踪**：`consistency_character` 同一次调用顺带输出 `arc { stage 0-4, progress, currentEmotion, recentChange }`（独立 `CharacterConsistencySchema`，world_rule 仍用原 schema），写回时记 `arcAsOfChapter`。作者在 `/characters` 弧线卡手改即置 `Character.arcEditedAt` 锁定，AI 不再覆盖；「交还 AI 跟踪」= PATCH `arcTrackedByAi: true`。写作页人物 Tab 展示「现状」
- **大纲结构视图**（`/outline` 第 4 个视图）：三幕（按计划章数 25/50/25，恰好三卷时按卷）+ 五个关键节拍落点 + 张力心电图（每章冲突分 vs 理想张力参考线，未体检章断开不连线）
- **世界观时间线**：`WorldEntry.timelineYear` 全链路暴露（新建也可直接设置顶/禁忌/年代）。`lib/timeline.ts` 解析自由文本年代（公元前/N 年前/中文数字/今年）。右栏「时间线」segment、`/world` 历史分类时间轴（年代/事件/涉及人物）、`/worldview` 跨作品横向时间轴（每部作品一行）。演示作品补「东跨院大火（十年前）」
- **快捷键自定义**：`lib/shortcuts.ts` 注册中心（命令面板 ⌘K / 保存 ⌘S / 专注模式 ⌘. / 新增 AI 续写一段 ⌘J），存 `UserSettings.shortcuts`（只存与默认不同的项）+ localStorage 缓存；设置 → 快捷键 Tab 录制组合键，拒绝编辑器内置键 / 浏览器保留键 / 冲突；帮助里的速查表显示当前绑定
- **邮件找回密码**（saas 模式）：`PasswordResetToken`（只存 sha256、30 分钟、一次性、新链接作废旧链接）；`MailService`（nodemailer，`SMTP_*`；`MAIL_LOG_ONLY=1` 本地联调）；`GET /auth/capabilities`、`POST /auth/forgot-password`（不论邮箱是否存在都 202，同邮箱 60s 冷却）、`POST /auth/reset-password`（条件更新防并发重放，成功后撤销全部会话）；登录页忘记密码表单 + `/reset-password` 页。未配 SMTP 时如实显示不可用

### 新增 migration

`20261214090000_word_count_mode_char`（数据归位）· `20261214114131_character_arc_tracking`（arcEditedAt / arcAsOfChapter）· `20261214115343_password_reset_tokens`

### 新增错误码

`BACKUP_INVALID` / `WORK_NOT_IN_TRASH` / `PASSWORD_RESET_UNAVAILABLE` / `RESET_TOKEN_INVALID`

### 验证

- `pnpm build:shared` + api / worker / studio 三包 tsc 全绿；`nest build` ✅；`next build` ✅（21 路由全部预渲染，含新 `/reset-password`）
- `pnpm smoke`（`scripts/smoke-api.mjs`，mock LLM）**201 / 201** 通过，覆盖 onboarding 全流程、章节/卷/场景/修订/回收站、24 个编辑器 AI 任务 + 取消、章节级任务、全文体检、4 个工具、5 种导出、通知/设置/配额、L1 全部聚合页、搜索、备份、作品永久删除；跑完自动清理测试数据
- 浏览器实测：创建引导 5 步 → 写作页（自动保存、续写换段、丢弃精确还原）→ 全文体检刷新 → 结构视图 / 跨作品时间轴 / 弧线卡 / 改键后新组合生效旧组合失效
- saas 实例（独立端口 + MAIL_LOG_ONLY）实测找回密码全链路：未知邮箱同样 202、冷却 429、坏令牌/重用令牌 400、旧会话 refresh 401、旧密码 401、新密码 200

### 仍未做

- 微信 OAuth（需 ICP 备案）
- 找回密码在 single 模式不适用（单机无密码）；真实 SMTP 发信未实测（本轮用 MAIL_LOG_ONLY 验证）
- 真实 LLM 下的弧线追踪输出质量未评估（本轮全部用 mock）

## 真实模型评估与质量修复（2026-12-14，OpenCode Go / deepseek-v4.1-flash）

接入：与 Riot 的「OpenCode Go」服务方同配置——`LLM_BASE_URL=https://opencode.ai/inference/go/v1`、
`LLM_DEFAULT_MODEL=deepseek-v4.1-flash`、`LLM_EXTRA_HEADERS={"x-opencode-session":"{{session_id}}",...}`、`LLM_THINKING=off`。
两个客户端（worker `llm-client.ts` / api `tools/llm-client.ts`）共用 `@ai-novel/shared` 的 `parseLlmExtraHeaders / llmThinkingField`。

**两个接入坑**：①DeepSeek V4 是推理模型，思考 token 计入 max_tokens，短续写 200 token 预算会被吃光 → `LLM_THINKING=off`（同时快 4-6 倍）；
②api 进程里 `${session_id}` 被 Prisma Client 的 dotenv-expand 展开成空串 → 占位符改 `{{session_id}}`，空值头直接报错。

全量 43 个任务真实跑通。**效果好**：续写（贴人物、用伏笔细节、「」不乱、短/中/长分得开）、章节摘要/digest/伏笔提取/单章体检、创建引导、大纲续写。

**发现并修复**：
- **改写越界写进后文**（会造成正文重复）：`editor-rewrite-polish.ts createOverrunGuard`——流上检测后文开头 10 字，命中即截断并掐流；末尾扣住 9 字和尾随空白，保证推到编辑器的与最终文本一致
- **全文体检读的是旧稿 digest**（根因）：seed 换正文时只清 digestHash 不清 digest、且从不写 contentHash，过期判断永远不成立。编排器现在先补 contentHash、`digestHash !== contentHash`（含 null）即重算；<50 字的章跳过并收掉旧问题；seed 改为写 hash、清旧 digest，并对存量做一次修复
- **体检噪音**（53 条→34 条→页面 19 行）：按题材判断节奏（慢热悬疑不按爽文密度量）；"特质没出现"不算 OOC；`dropNonFindings` 丢「无从判断」「缺陷未被触发」；「目标未设」正则补全；/analyze 同类章节问题 ≥3 章合并成一行、展开看各章具体说法
- **体检耗时**：叶子任务 4 路并发（`runPool`），只重查变更章时 203s → 51s
- **灵感**：上下文带角色简介/定位（不再把沈澜写成「她」、不再造第二个王府长史）；引号跟全书风格
- **多版本续写**半句结尾：提示词 + `trimToSentence`
- **改写长度**：增强冲突 / 加爽点放到 1.0-1.6x，自由改写 0.8-2.0x 且「内心独白」必须写出想法；加爽点禁止提前透支后文剧情（实测曾凭空打开匣子）；改写 / 润色禁止编造数字事实
- 题材 / 风格代码（xuanhuan/literary）在所有 prompt 里换成中文标签（`shared/genre-labels.ts`）；大纲工具带角色与近 5 章摘要；设定生成器 summary 改为陈述句；演示作品题材改为悬疑

**第三轮（同日）**：
- **设定 / 角色生成器绑定作品**：之前弹窗让选目标作品，但生成只看题材——造出与书里人物撞姓、撞职能的角色。`world_batch / character_batch` 加可选 `workId`，service 读五字段要点 + 已有角色 + 已有设定注入 prompt（不重名、不复制职能、至少与一个已有角色或设定发生关系），并在落库前剔除与已有条目同名的结果（`output.skippedDuplicates` 返回被剔除的名字，弹窗提示）。坐标里的每个名额都要求是新人：书里已有主角时再要 hero×1，会得到一个新的同定位角色而不是重抄苏离（修之前 6 个只回来 4 个）。实测新角色全部挂上苏青黛 / 小满 / 裴九娘 / 木匣
- **灵感反派**：要求从书里还没人占的位置出手（换机构 / 资源 / 站在势力外面），不与已有角色同姓（亲缘除外）。实测 3 次 9 个反派无一复制裴九娘的职能
- **单章体检读正文**：放得下（≤5000 字）就读全文，digest 只给超长章——之前拿摘要判「冲击力被冲淡」，证据写的是「摘要里只有一句」
- **全书检查只看已写章**：core_check / pacing_check 排除无 digest 的章；core_drift 引用未写章的证据剔除。实测此前一条 core_drift 引用了第 14 章（未动笔）里根本不存在的一句话
- **慢热题材降噪**（`shared.isSlowBurn`：悬疑 / 历史 / 文学风 / 深沉风）：「反应太克制、缺情绪爆点」类 excitement_lack 和换个类别说同一件事的 pacing_low 在落库时过滤；悬疑章停在疑问上不算 goal_unclear；pacing_check 按题材打分，低谷不满 3 章不报
- **ooc 降噪**：模型自己承认「与缺陷不矛盾 / 符合设定」的、自我打折扣（「略有冲突」「微妙张力」）的不报；还在写（非 done）的章没达成本章目标不报；「没交代是否见血」类信息缺口不算 rule_break
- 结果（同一本书真实模型多次重跑）：34 条（其中 8 条冲击力、2 条编造证据）→ 22 条；综合分 56 → 70；只重查变更章 27-57 秒。剩下的是能改的：老周无触发地主动透露尸数、苏离对沈澜的信任翻转缺触发事件、两次滴血纹路长的笔数不一致、几处复盘段落重复

**仍可改进**：同一本书多次重跑，体检条目有 ±4 条的波动（模型随机性）；pacing_low 里仍有少量「描写偏长」类编辑意见，属于可选的润色建议。


## 以新作者身份试用后的可用性修复（2026-12-14）

在浏览器里从零走了一遍「新建一本民国悬疑 → 写第一章 → 规划后续章节」，按卡住的地方修：

- **空章续写跳过整章**：新书第一章为空时点「续写一段」，AI 从「本章目标」的**最后一件事之后**写起，开篇事件全被跳过。续写 prompt 现在把章目标标为「本章计划（整章要走完的路线，不是已发生的事）」，空章明确要求从计划里第一个事件写起
- **第一章目标 = 整个第一幕**：创建引导生成的首章梗概把第一幕所有情节塞进了第一章。`onboard_chapter1_outline` 限定只覆盖第一幕开头 1-2 个事件（一章 3000 字的量）
- **不相干素材注入续写**：全局素材（测试期存的「七星龙渊 / 江湖客栈」）被当作每本书的笔法参考。现在只注入绑定本作品的素材 + **置顶**的全局素材（worker 与 api ContextBuilder 同口径），素材库页说明同步改
- **书名候选被当灵感插正文**：引导未选用的书名改存为 `status=archived`、标签「备选书名」，不再出现在写作页「未用灵感 · 一键插回正文」
- **章号重复**：引导建的第一章标题从「第1章 序章」改为「序章」；右栏上下文头部改用 `chapterLabel`
- **「告诉 AI 你想要什么改进」实际是续写**：建议 Tab 输入了要求 → 改写光标所在段落（bubble_rewrite）；留空回车才续写。placeholder 说清两种行为
- **大纲页没有 AI 入口**：加「AI 规划后续章节」（复用 ToolsHost 大纲生成器）。生成器现在读取已有分卷（标题 / 描述 / 已写 / 计划章数），第一卷输出为**最后一章所在卷的剩余章节**；导入时按卷序号并入已有卷，不再在三幕卷后面另起「卷四」。实测新书卷一 1 章 → 补出第 2-10 章并入卷一，卷二卷三不动。章节 number 上限 200 → 5000（长篇会撞）
- **创建引导第 2 步最劝退**：新增 `POST /tools/core_suggest`（一句话故事 → 五字段 + 题材 / 风格 / 2-4 个标签），第 2 步「AI 帮我填」只填空着的格子；原来那张「写好后我会帮你校验」的卡并没有任何校验，换成如实说明
- **第 3 步**：不再预选「玄幻」，题材改为必选；标签改为选填并支持自定义（标签池全是爽文标签，写悬疑的作者没得选）；AI 起草的题材 / 风格 / 标签作为预选
- **工作台**：顶部「最近创作」和下方「最近更新」是同一批作品。改为「继续写作」卡（`DashboardResponse.continueWriting`：最近改过且有正文的那一章 + 末尾 80 字，一键回到编辑器），空账号显示开书引导
- `lib/ime.ts`：输入法回车判断从 Editor 抽出共用

验证：三包 tsc 全绿；`pnpm smoke` 207/207（新增 core_suggest、dashboard.continueWriting 断言）；浏览器逐项复验（真实模型）。

**第二轮试用（同日，人物 / 世界观 / 分析 / 导出 / 设置）**：
- **引导生成的角色把标签当别名存**：`tags`（「纸扎铺」「假名送尸」）写进了 `aliases`，而别名是正文认人用的——正文一提纸扎铺就算阿蘅出场。改为标签拼进 intro 末尾、aliases 留空；`onboard_character_seed` 新增必填 `flaw`（内心缺陷，主角须与五字段一致），commit 写入 `Character.flaw`。角色生成器导入（ToolsHost）有同样的 `aliases: c.tags`，一并改掉。存量数据经作者确认后已清理：23 个角色的标签别名移除（只删能在引导草稿 / 角色生成器输出里对上的标签，「周伯 / 长史 / 青黛 / 阿离」这类真别名保留），标签挪到简介末尾「标签：…」，受影响 6 本书的出场记录已重建
- **体检把未写的空章算作「已写到」**：角色掉线检查的「全书最新章」改为最后一个有 digest 的章，不再在第 1 章刚写完时报「主角连续 9 章未出场」
- **短篇分数误导**：正文 < 3000 字时 /analyze 综合分灰显并注明「篇幅太短，仅供参考」（一章 400 字能拿 95 分）
- **导出三个问题**：①只按 `chapter.order` 排序，而 order 每卷从 1 重数 → 多卷作品导出成「卷一第1章、卷二第1章、卷一第2章…」，改为卷序 + 卷内序；②整书 / 整卷导出跳过空章（单章导出照旧）；③标题自带「第N章」时不再导出成「第 1 章 · 第1章 序章」
- **永久删除作品后通知残留**：导出完成通知（`n_<exportId>`）无外键，删书后仍在通知栏且链接失效。`hardRemove` 一并删除；`pnpm smoke` 不再每跑一次往通知栏塞 6 条
- **未知路由返回 404 + INTERNAL_ERROR**：error filter 兜底映射 404 → `NOT_FOUND`（新错误码）、429 → `RATE_LIMITED`
- 右栏上下文「字数」改读每次保存都会更新的章节列表，不再等 45s 轮询

验证：三包 tsc 全绿；`pnpm smoke` 207/207，且跑完通知栏无残留；真实模型复验体检（新书 0 条误报）与导出（单卷 / 多卷顺序、空章、标题）。

**第三轮：作者反馈「随便用一下一堆问题」后的逐页重测（2026-12-15）**：

- **人物关系图重写**（`components/RelationGraph.tsx`）：旧版主角居中 + 环形，三人就排成一条竖线；节点拖不动、标签截成 3 个字、只能删了重建、卡片里放不大。新版是可编辑画布：≤8 人圆形均布（三人是三角形）、更多人力导向；拖动人物改位置并持久化（`Character.graphX/graphY`，migration `character_graph_position`，`PUT /works/:workId/relation-layout` 保存 / `reset`）；选中人物拖 ＋ 到另一人建关系；点连线弹出编辑（类型 / 暗线 / 反向 / 删除，新增 `PATCH /relations/:id`）；滚轮或触控板缩放（卡片里需 ⌘/Ctrl）、拖空白平移、适应画布、自动排列；带箭头；全屏「放大编辑」。关系类型按关键词归 6 色，自填类型也有合理颜色。窄屏（body zoom）下坐标换算已验证
- **下拉框在卡片底部被裁**：通用 `Select` 放不下时向上展开（「角色 A / B 选不到」的根因）
- **写作页正文区太小**：AI 续写条并入编辑器底部状态栏（`Editor.statusSlot` + `AIContinueBar compact`），三行变两行；专注模式正文居中、隐藏 AI 助手
- **人物页**：四个核心字段（简介 / 欲望 / 缺陷 / 成长弧线）直接在详情里编辑，停笔 0.8s 或失焦自动保存，切角色时未存的改动立即落库；「主角欲望」等错误标签改正；新增「人物关系」区块
- **世界观卡片**：summary 打头 + 完整描述（约束 / 代价 / 缺口）可展开，之前只在编辑弹窗里能看到
- **大纲章卡**：本章计划可直接在卡片上改（⌘/Ctrl+回车保存，带乐观锁冲突提示），标题仍可点进写作页
- **核心冲突永远像选中**：强调改为「全书主轴」角标，不再用与焦点相同的紫框
- 其它：AI 写作记录 tool_* 等类型显示中文（映射表用 `satisfies Record<AITaskType, string>` 保证新类型不漏）；⌘K 章节命中带书名、不重复章号；过期的导出通知标「下载链接已过期」且不再尝试下载；版本历史打开即预览最近一版；剩余几处 tooltip 统一走 `chapterLabel`

验证：三包 tsc 全绿；`pnpm smoke` 216/216（新增关系编辑 / 反向 / 位置保存与重置断言）；浏览器在 1440×860 与 1100×720 两种窗口逐项复验。

## 编辑器打磨（2026-12-15，对标商业码字软件）

逐项对照后补齐 / 修掉的：

- **查找替换**（`components/editor/search.ts` + `FindPanel`）：⌘F 查找、⌘⌥F / Ctrl+H 替换。在文档模型上按段落拼文本匹配（加粗 / 着色切开的字也能搜到），Decoration 高亮全部命中、当前项单独着色；回车 / ⇧回车跳转，选中文字按 ⌘F 直接带入；替换与「全部替换」都是事务，全部替换一次 ⌘Z 撤回
- **粘贴清洗**（`typeset.ts handleCleanPaste`）：外部来源（Word / 网页 / 记事本）一律按纯文本、一行一段，去空行、去段首段尾空白（含全角缩进「　　」），不带字体颜色；编辑器内部复制（带 `data-pm-slice`）保持原样。关掉了中文稿用不着的拼写检查红线
- **一键排版**（工具栏「排版」）：删空段、去首尾空白、中文旁半角 `, ; : ? ! .` → 全角、`...`/`。。。` → `……`、`--` → `——`、中文间多余空格、引号按本章多数派统一（直引号成对转换）。一次事务，⌘Z 可撤；只动普通段落，标题 / 引用 / 场景分隔不动；英文句子不受影响
- **正文排版设置**（工具栏「Aa」，`lib/editor-prefs.ts`，每台设备 localStorage）：字体（黑 / 宋 / 楷）、字号、行距、段距、首行缩进两字（CSS `text-indent`，不往正文加空格）、版心宽度（640 / 760 / 920）。原先这些写死在 CSS
- **打字机模式**：当前行保持在可视区 40% 高度；底部留白按滚动区实际高度算，窄屏 CSS zoom 下的滚动换算已处理
- **状态栏**：「本章 N / 目标 字」+ 进度条（点目标数字修改，默认 3000）、「选中 N 字」
- **切章记住滚动位置**（会话内）：边滚边记，切回来接着看
- **本地草稿**（`lib/local-draft.ts`）：每次改动 800ms 后镜像到 localStorage，保存成功即清；打开章节时若本地那份比服务器新且内容不同，顶部提示「恢复本地草稿 / 丢弃」。覆盖断网 / 服务重启 / 浏览器崩溃丢字
- **性能**：每个键都 `setSaveState({kind:"dirty"})` 新对象 → 整个写作页（侧栏 / 编辑器 / 右栏）每键重渲染；改为已是 dirty 就不再 set。字数统计节流到 150ms。4.2 万字章节实测按键事件 >16ms 的最长从 64ms 降到 40ms
- **真 bug：打开章节就白存一次**：加载完成时 `setEditable(true)` 会派发 Tiptap update 事件，被当成正文改动 → 每打开一章 version +1；两个标签页开同一章时会凭空弹出版本冲突。改为 `setEditable(x, false)`，实测切章 0 次 PATCH、打字照常保存
- 专注模式正文居中、隐藏 AI 助手；AI 续写条并入状态栏（见上一节）

验证：前端 tsc 全绿；新代码 eslint 无新增问题；浏览器实测查找 / 替换 / 撤销、粘贴、排版、字体缩进、打字机位置、滚动记忆、本地草稿恢复与清除、长章节输入延迟。

## 改动影响 · 可试用版（2026-12-22，内核验证）

作者写下想改什么 → 逐章读原文 → 列出要跟着改的段落（原文、理由、必须改 / 可能要改）。只读不改正文。入口：构思 → 改动影响（`/impact?work=`）；「我的小说」页可导入 TXT 旧稿。

- **做法**（`apps/worker/src/services/impact-analysis.ts`）：每章梗概（缓存在 `Chapter.impactBrief/impactBriefHash`，正文没变不重写）→ 按全书梗概推演哪些事不再成立 → 带着推演逐章并行读原文。不依赖故事模型。
- **提示词不要随手改**：`prompts/impact-builders.ts` 与 `experiments/story-model/chapread.mjs` 逐字一致。要改先在 experiments 里用没见过的题重测。`experiments/story-model/product.mjs` 可通过产品接口跑标准答案。
- **没读成的章必须列给作者**（`output.failedChapters`），不能当成“没有影响”。
- 结果与作者反馈（确实要改 / 不用改 / 漏掉了哪里）都存在 `AITask.output`，没有新表。写梗概用原生 SQL，避免动 `Chapter.updatedAt`。
- 段落 = `plainText` 按换行切（`shared.splitParagraphs`），前后端和 worker 共用。
- 导入旧稿优先沿用标题里的章号（`shared.manuscriptNumbers`），卷首 / 楔子编 0；各卷从第一章重数时改为按先后编号。
- 顺手修复：章节列表改按卷序排（原先按卷 id 排，多卷作品会乱序）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/works/import-manuscript` | 导入旧稿，新建作品（body 上限 40mb）|
| POST / GET | `/works/:workId/impact` | 开始一次分析 `{ ask, chapterId?, paragraphs? }` / 历史 |
| GET | `/impact/:id` | 状态、进度、结果 |
| PATCH | `/impact/:id/feedback` | `{ itemId, verdict }` 或 `{ missed }` |
| GET | `/chapters/:id/paragraphs` | 本章段落（选改哪几段用）|

产品接口实测（真实模型，各跑一遍，标准答案由 AI 标注）：只给一句话时，必改处找到 96% / 100%（星陨之时两套题）、91%（12 万字长篇）；“可能要改”只有约一半。真实网文和作者还没试过。
