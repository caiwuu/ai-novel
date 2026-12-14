-- CreateTable
CREATE TABLE "UserQuota" (
    "userId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "aiCalls" INTEGER NOT NULL DEFAULT 0,
    "byCategory" JSONB NOT NULL DEFAULT '{}',
    "costMicroUsd" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserQuota_pkey" PRIMARY KEY ("userId","period","bucket")
);

-- CreateIndex
CREATE INDEX "UserQuota_userId_period_idx" ON "UserQuota"("userId", "period");

-- AddForeignKey
ALTER TABLE "UserQuota" ADD CONSTRAINT "UserQuota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
