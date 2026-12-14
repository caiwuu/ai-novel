/*
  Warnings:

  - Added the required column `category` to the `ConsistencyIssue` table without a default value. This is not possible if the table is not empty.

*/
-- DropIndex
DROP INDEX "ConsistencyIssue_workId_resolvedAt_idx";

-- AlterTable
ALTER TABLE "Chapter" ADD COLUMN     "analyzedAt" TIMESTAMP(3),
ADD COLUMN     "analyzedHash" TEXT;

-- AlterTable
ALTER TABLE "ConsistencyIssue" ADD COLUMN     "category" TEXT NOT NULL,
ADD COLUMN     "resolvedBy" TEXT,
ADD COLUMN     "taskId" TEXT;

-- CreateIndex
CREATE INDEX "ConsistencyIssue_workId_level_resolvedAt_idx" ON "ConsistencyIssue"("workId", "level", "resolvedAt");
