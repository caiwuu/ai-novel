-- AlterTable
ALTER TABLE "AITask" ADD COLUMN     "parentTaskId" TEXT,
ADD COLUMN     "streamSequence" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "AITask_userId_parentTaskId_idx" ON "AITask"("userId", "parentTaskId");
