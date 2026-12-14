# AI 小说工坊

AI 辅助的长篇小说创作 IDE。写作优先，AI 是"编辑助手"而不是"生成器"。

- 前端 `ai-novel-studio/` — Next.js 16 + React 19 + Tailwind v4
- 后端 `apps/api/` — NestJS + Prisma（HTTP / SSE / 任务入队）
- 队列 `apps/worker/` — BullMQ Worker（所有 AI 任务在这里真正执行）
- 共享 `packages/shared/` — 前后端共用类型

---

## ⚠️ 启动需要三个进程

这是最容易踩的坑：**只起 api + web，界面能打开、能写作，但所有 AI 功能会永远卡在"排队中"**。

AI 任务是异步的：API 把任务写进 Redis 队列（BullMQ），worker 从队列取出来执行，
再通过 SSE 把结果推回前端。**没有 worker 就没有消费者**，任务能正常入队，只是永远没人取。

分三个终端启动：

```sh
# 终端 1 — 后端 API
pnpm dev:api                              # http://localhost:4000/api/v1

# 终端 2 — 前端
pnpm dev:web                              # http://localhost:3000

# 终端 3 — AI 任务执行器（续写 / 改写 / 润色 / 体检 / 摘要 / 导出）
pnpm --filter @ai-novel/worker start:dev  # 无端口
```

**不要写成 `pnpm dev:api & pnpm dev:web`**——它们会成为同一会话的子进程，
中断任意一个，另一个会跟着退出。

> `pnpm dev` 只并行起 api + web，**不含 worker**。用它同样会遇到 AI 卡住。

worker 启动成功的标志是这两行：

```
[worker] ready
[exports] ready
```

### 还需要两个容器

常驻依赖，一般起一次就不用管：

```sh
docker compose up -d redis     # BullMQ 队列本身；挂了 worker 也白搭
docker ps | grep -E "postgres|redis"   # 确认都在跑
```

Postgres 由用户独立容器维护（`pgvector/pgvector:pg16`，root/root，5432）。

---

## 首次准备

```sh
# 1. 建库（Postgres 容器已在跑的前提下）
docker exec postgres psql -U root -d postgres -c "CREATE DATABASE ai_novel;"

# 2. 起 Redis
docker compose up -d redis

# 3. 装依赖 + 编译共享包
pnpm install
pnpm build:shared

# 4. 建表
pnpm prisma:migrate

# 5. 灌演示数据（local 用户 + 《星陨之时》14 章 + 角色 / 设定 / 伏笔）
pnpm seed
```

`@ai-novel/shared` 走"先编译再被依赖"模式。**改完它必须 `pnpm build:shared`**，
否则 api / worker / web 三边拿到的是旧类型。

### 环境变量

`apps/api/.env`：

```
APP_MODE=single          # single 无需登录，userId 固定 'local'；saas 才启用 JWT
PORT=4000
DATABASE_URL=postgresql://root:root@localhost:5432/ai_novel?schema=public
REDIS_URL=redis://localhost:6379
APP_SECRET=              # saas 模式必填：openssl rand -hex 32
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=
LLM_DEFAULT_MODEL=deepseek-chat
LLM_MOCK=0
```

`apps/worker/.env`：同上 LLM 段，另加 `WORKER_CONCURRENCY=4`、`LLM_TIMEOUT_MS=90000`。

> **`LLM_MOCK=1` 时 worker 不发真实请求**，返回 mock JSON（没有手写样例的任务按其 JSON Schema 自动合成合法数据）。
> 调试链路时用它可以完全不花钱；要看真实生成效果就设 `0` 并填好 `LLM_API_KEY`。

找回密码（仅 saas 模式）需要邮件服务：配置 `SMTP_HOST / SMTP_PORT / SMTP_SECURE / SMTP_USER / SMTP_PASS / MAIL_FROM`，
以及重置链接用的前端地址 `APP_PUBLIC_URL`。不配时登录页会如实显示"暂不可用"；本地联调可设 `MAIL_LOG_ONLY=1` 把邮件打到 api 日志里。

---

## 常用命令

| 目的 | 命令 |
| --- | --- |
| 起后端 | `pnpm dev:api` |
| 起前端 | `pnpm dev:web` |
| 起 worker | `pnpm --filter @ai-novel/worker start:dev` |
| 编译共享包 | `pnpm build:shared` |
| 重灌种子 | `pnpm seed`（保守：只补新数据）|
| 重建演示作品 | `SEED_RESET_DEMO=1 pnpm seed`（强制换正文 + 删多余章）|
| 数据库 GUI | `pnpm prisma:studio` |
| 健康检查 | `curl http://localhost:4000/api/v1/health` |
| 全量 API 冒烟 | `pnpm smoke`（先用 `LLM_MOCK=1` 起 api + worker；~200 断言，自动清理测试数据，失败时退出码非 0）|
| 类型检查（三包） | `pnpm --filter @ai-novel/api exec tsc -p tsconfig.json --noEmit`（api / worker / ai-novel-studio 各一次） |
| 生产构建验证 | `cd ai-novel-studio && pnpm exec next build` |
| 单机全栈部署 | `cp deploy/env.production.example .env && docker compose -f docker-compose.prod.yml up -d --build` |

---

## 排障

### AI 功能一直转圈 / 任务卡在"排队中"

99% 是 **worker 没启动**。确认方法：

```sh
# 1. 有没有 worker 进程
pgrep -fl "worker/src/main.ts"

# 2. 队列里是否堆积（wait 有数字、active 为 0 = 无人消费）
docker exec ai-novel-redis redis-cli LLEN bull:ai-tasks:wait

# 3. 数据库里的任务状态
docker exec postgres psql -U root -d ai_novel -t \
  -c "SELECT status, count(*) FROM \"AITask\" GROUP BY status;"
```

起 worker 后积压会自动消费。**如果积压是反复点击攒下的重复任务，
建议先清掉再起**，否则会一次性真实调用多次 LLM：

```sh
# 清队列
docker exec ai-novel-redis redis-cli DEL bull:ai-tasks:wait
# 把 DB 里的孤儿任务标记掉
docker exec postgres psql -U root -d ai_novel \
  -c "UPDATE \"AITask\" SET status='cancelled', \"finishedAt\"=now() WHERE status='pending';"
```

> 已知体验问题：worker 不在时前端只会无差别转圈，不会提示"没有消费者"。
> 彻底的解法是给 `/health` 加 worker 心跳、前端派发前先探测。

### 端口被占用

```sh
lsof -nP -iTCP:3000 -iTCP:4000 -sTCP:LISTEN
```

### 改了 `packages/shared` 后类型对不上

```sh
pnpm build:shared
```

### Prisma 报字段不存在

拉取新 migration 后需要重新生成 client：

```sh
cd apps/api && npx prisma migrate deploy && npx prisma generate
```

---

## 文档索引

| 文件 | 内容 |
| --- | --- |
| `AGENTS.md` | 开发进度、里程碑记录、API 速查、历史决策（**信息最全**） |
| `讨论.md` | 后端方案设计稿（数据模型 / AI 任务编排 / 实施路线图） |
| `REQUIREMENTS.md` | 前端 UI 需求（含附录 A/B/C） |
| `功能审计.md` | 2026-08-29 需求 vs 实现逐按钮对照 |
| `审计-前端交互/` | 2026-08-30 全量交互审计（736 个交互点 / 339 条缺陷 / 修复记录），从 `00-总报告.md` 读起 |
