-- AlterTable
ALTER TABLE "Volume" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "description" TEXT;

-- CreateIndex
CREATE INDEX "Volume_workId_deletedAt_idx" ON "Volume"("workId", "deletedAt");
