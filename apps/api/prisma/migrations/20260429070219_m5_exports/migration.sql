-- CreateTable
CREATE TABLE "ExportTask" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workId" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT,
    "includeAnnotations" BOOLEAN NOT NULL DEFAULT false,
    "includeAiMarks" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "filePath" TEXT,
    "fileMime" TEXT,
    "fileSizeBytes" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExportTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExportTask_userId_createdAt_idx" ON "ExportTask"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ExportTask_workId_createdAt_idx" ON "ExportTask"("workId", "createdAt");

-- CreateIndex
CREATE INDEX "ExportTask_status_idx" ON "ExportTask"("status");

-- AddForeignKey
ALTER TABLE "ExportTask" ADD CONSTRAINT "ExportTask_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExportTask" ADD CONSTRAINT "ExportTask_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE CASCADE ON UPDATE CASCADE;
