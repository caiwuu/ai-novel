#!/bin/sh
# api 容器入口：迁移 →（可选）演示种子 → 启动
set -e
cd /app/apps/api

echo "[entrypoint] prisma migrate deploy..."
./node_modules/.bin/prisma migrate deploy

if [ "$SEED_DEMO" = "1" ]; then
  echo "[entrypoint] seeding demo data (idempotent)..."
  ./node_modules/.bin/ts-node --transpile-only -P tsconfig.json prisma/seed.ts \
    || echo "[entrypoint] seed failed (non-fatal, continuing)"
fi

echo "[entrypoint] starting api..."
exec node dist/main.js
