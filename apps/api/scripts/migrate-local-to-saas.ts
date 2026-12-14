/**
 * §10.5 单机模式 → 多租户模式迁移脚本（M6.5）。
 *
 * 用法：
 *   pnpm --filter @ai-novel/api exec ts-node scripts/migrate-local-to-saas.ts <targetUserId>
 *
 * 例如：
 *   1. 切到 saas 库，先调 /auth/register 创建一个真实账号，记下 id（u_xxxxx）
 *   2. 把单机库 dump 出的数据导入到 saas 库
 *   3. 跑：pnpm ... migrate-local-to-saas.ts u_01HXXXXX
 *   4. 脚本会把所有 userId='local' 的行迁到 targetUserId
 *
 * 注意：
 *   - 脚本是幂等的：跑两次结果一样
 *   - 如果 targetUserId 不存在会立即报错退出
 *   - 跑完后会打印每张表迁移条数，便于人工核对
 *
 * 涉及的表（所有 userId 列）：
 *   Work / Character / WorldEntry / Foreshadow / AITask / UsageDaily /
 *   WorkOnboarding / Notification / UserSettings / ExportTask
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const TABLES = [
  "Work",
  "Character",
  "WorldEntry",
  "Foreshadow",
  "AITask",
  "UsageDaily",
  "WorkOnboarding",
  "Notification",
  "UserSettings",
  "ExportTask",
] as const;

async function main(): Promise<void> {
  const targetUserId = process.argv[2];
  if (!targetUserId) {
    console.error("Usage: ts-node migrate-local-to-saas.ts <targetUserId>");
    process.exit(1);
  }

  const target = await prisma.user.findUnique({ where: { id: targetUserId } });
  if (!target) {
    console.error(`Target user ${targetUserId} not found. Register first via /auth/register.`);
    process.exit(2);
  }

  console.log(
    `Migrating data from userId='local' to ${target.id} (${target.email}) ...`,
  );

  let total = 0;
  for (const table of TABLES) {
    // 用 raw 一来避免给每张表写 typed updateMany；二来字段名都是 "userId" 一致
    const r = await prisma.$executeRawUnsafe(
      `UPDATE "${table}" SET "userId" = $1 WHERE "userId" = 'local';`,
      target.id,
    );
    console.log(`  ${table.padEnd(18)} → ${r} rows`);
    total += Number(r);
  }

  // 处理 local 占位行：单机 mode 不需要 User 行；如果之前的 seed 给了 id='local' 的占位，
  // 这里删掉避免外键混乱（业务表此时已不再引用它）
  const localUser = await prisma.user.findUnique({ where: { id: "local" } });
  if (localUser) {
    await prisma.user.delete({ where: { id: "local" } });
    console.log("  removed placeholder User { id: 'local' }");
  }

  console.log(`\nDone. ${total} rows migrated.`);
  console.log("Next step: set APP_MODE=saas + APP_SECRET, restart the API.");
}

main()
  .catch((e) => {
    console.error("[migrate] failed:", e);
    process.exit(3);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
