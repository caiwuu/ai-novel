# AI 小说工坊

基于 `UI/ui.png` 设计稿衍生出的 **AI 辅助小说创作 IDE** 静态原型。

> 设计原则：写作优先（Writing First），一切围绕"当前章节"展开。
> 类比：写代码 → VSCode；写小说 → 这个工具。
> AI 是"编辑助手"而不是"生成器"。

## 技术栈

- Next.js 16（App Router）+ React 19
- TypeScript
- Tailwind CSS v4
- 原生 SVG 图表与图标，无第三方依赖

## 路由 / 页面

| 路径 | 说明 | 关键内容 |
|---|---|---|
| `/` | **写作模式**（默认入口，80% 时间在这） | 章节树 / 沉浸式编辑器 / 选区段落级 AI 浮动条 / AI 助手底部面板 / 右侧动态上下文（人物·伏笔·世界规则·写作数据）/「我卡住了」弹层 |
| `/compose` | **构思·故事内核** | 故事内核卡（欲望/阻碍/缺陷/冲突/代价 + AI 张力体检）/ 人物关系图（SVG 节点+关系标签）/ 世界规则速览 / 大纲进度 |
| `/characters` | **人物库** | 人物列表 / 人物详情（欲望·缺陷·弧光·关系网·成长曲线）/ AI 一致性检查 / 出场记录 |
| `/world` | **世界观** | 5 大设定分类侧栏 / 条目卡（含禁忌标识）/ AI 设定一致性提醒 |
| `/outline` | **大纲** | 三幕结构鸟瞰 / 章节卡（状态·目标·冲突值·爽点·伏笔）/ 拖拽预留位 |
| `/analyze` | **分析·体检报告** | 综合健康度环 / 节奏曲线 / 核心指标 vs 同类均值 / 冲突密度热力图 / 爽点散点图 / 角色活跃度 / AI 体检建议清单 |

## 核心交互

- **路由级 tabs**：顶栏「写作 / 构思 / 分析」直接切路由；构思页内有二级导航（故事内核 / 人物 / 世界观 / 大纲）
- **「我卡住了」弹层**：写作页右下角浮起的卡片，提供 3 类（剧情/冲突/人物）共 9 条建议，不打断写作
- **段落级 AI 浮动条**：选中段落上方出现"AI改写 / 扩写 / 增强冲突 / 加细节 / 压缩"
- **章节树状态图标**：✅完成 / ⚡爽点 / 🟡草稿 / 🔵正在写
- **三栏间灰色细缝**：每栏独立白卡 + 圆角 + 阴影，编辑卡内部不分隔

## 项目结构

```
src/
├── app/
│   ├── layout.tsx           — 根布局 + TopBar
│   ├── page.tsx             — 写作模式
│   ├── compose/page.tsx     — 构思·故事内核
│   ├── characters/page.tsx  — 人物库
│   ├── world/page.tsx       — 世界观
│   ├── outline/page.tsx     — 大纲
│   ├── analyze/page.tsx     — 分析·体检
│   └── globals.css
├── components/
│   ├── TopBar.tsx           — 顶部导航
│   ├── SubNav.tsx           — 构思下二级导航
│   ├── Sidebar.tsx          — 写作页左栏
│   ├── Editor.tsx           — 写作页中栏
│   ├── RightPanel.tsx       — 写作页右栏
│   ├── StuckPanel.tsx       — 「我卡住了」弹层
│   └── icons.tsx            — SVG 图标库
└── data/mock.ts             — 模拟数据
```

## 运行

本项目是 `pnpm workspace` 的一部分，建议在仓库根目录启动。

首次准备：

```bash
cd ..
pnpm install
pnpm build:shared
pnpm prisma:migrate
pnpm seed
```

启动依赖服务：

```bash
docker compose up -d redis
```

开发启动：

```bash
# 终端 1：后端 API
pnpm dev:api        # http://localhost:4000/api/v1

# 终端 2：前端
pnpm dev:web        # http://localhost:3000

# 终端 3：AI / 导出 worker（需要 AI、导出、分析等异步任务时）
pnpm --filter @ai-novel/worker start:dev
```

前端默认读取 `NEXT_PUBLIC_API_BASE_URL`，如需覆盖可在 `ai-novel-studio/.env.local` 中配置：

```bash
NEXT_PUBLIC_API_BASE_URL=http://localhost:4000/api/v1
```

构建 / 检查：

```bash
pnpm build
pnpm --filter ai-novel-studio lint
```

## 说明 / 边界

- 推荐 1280px+ 桌面浏览器；窄屏自动 zoom 缩放保留三栏视觉
- 前端已接入真实 API；AI 生成、导出、体检等能力需要同时启动 API 与 worker
