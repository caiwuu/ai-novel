-- CreateTable
CREATE TABLE "Scene" (
    "id" TEXT NOT NULL,
    "chapterId" TEXT NOT NULL,
    "workId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "title" TEXT,
    "povCharacterId" TEXT,
    "location" TEXT,
    "storyTime" TEXT,
    "goal" TEXT,
    "outcome" TEXT,
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "plainText" TEXT,
    "conflictScore" INTEGER,
    "excitementCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Scene_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Scene_chapterId_order_idx" ON "Scene"("chapterId", "order");

-- CreateIndex
CREATE INDEX "Scene_workId_idx" ON "Scene"("workId");

-- AddForeignKey
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "Chapter"("id") ON DELETE CASCADE ON UPDATE CASCADE;
