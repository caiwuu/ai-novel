# syntax=docker/dockerfile:1
# =============================================================================
# AI 小说工坊 — 单仓库多目标镜像
#
#   docker build --target api    -t ai-novel-api .
#   docker build --target worker -t ai-novel-worker .
#   docker build --target web    -t ai-novel-web .
#
# 通常不直接 build，由 docker-compose.prod.yml 统一编排。
# =============================================================================

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# openssl：Prisma 平台检测需要（缺失会误判 openssl 版本 → Query Engine 不匹配）
RUN corepack enable \
 && apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---- 依赖层（只 COPY 清单文件，充分利用缓存） ----
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY ai-novel-studio/package.json ai-novel-studio/
RUN pnpm install --frozen-lockfile

# ---- 构建层 ----
FROM deps AS build
COPY . .
RUN pnpm --filter @ai-novel/shared build \
 && pnpm --filter @ai-novel/api exec prisma generate \
 && pnpm --filter @ai-novel/api build \
 && pnpm --filter @ai-novel/worker build

# 前端：浏览器同源走 Caddy（/api/* 反代到 api），故默认相对路径
ARG NEXT_PUBLIC_API_BASE_URL=/api/v1
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter ai-novel-studio build \
 && rm -rf ai-novel-studio/.next/cache

# =============================================================================
# api：NestJS HTTP / SSE / 入队
#   entrypoint 里先 prisma migrate deploy（可选 SEED_DEMO=1 灌演示数据）再启动。
#   镜像保留完整 workspace node_modules（prisma CLI / ts-node seed 需要），
#   单机自托管场景体积换简单可靠。
# =============================================================================
FROM base AS api
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /app /app
COPY deploy/docker-entrypoint-api.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
ENV NODE_ENV=production PORT=4000
EXPOSE 4000
ENTRYPOINT ["entrypoint.sh"]

# =============================================================================
# worker：BullMQ 消费进程（AI 任务 + 导出）
#   fonts-noto-cjk：PDF 导出的中文字体（pickCjkFont 已内置该路径候选）
# =============================================================================
FROM base AS worker
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /app /app
ENV NODE_ENV=production
WORKDIR /app/apps/worker
CMD ["node", "dist/main.js"]

# =============================================================================
# web：Next.js standalone（自带精简 node_modules 的 server.js）
# =============================================================================
FROM node:22-bookworm-slim AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
# standalone 以 monorepo 根为 tracing root：server.js 位于 ai-novel-studio/ 下
COPY --from=build /app/ai-novel-studio/.next/standalone ./
COPY --from=build /app/ai-novel-studio/.next/static ./ai-novel-studio/.next/static
COPY --from=build /app/ai-novel-studio/public ./ai-novel-studio/public
EXPOSE 3000
CMD ["node", "ai-novel-studio/server.js"]
