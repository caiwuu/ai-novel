-- AlterTable
ALTER TABLE "Chapter" ADD COLUMN     "contentHash" TEXT,
ADD COLUMN     "digest" TEXT,
ADD COLUMN     "digestEditedAt" TIMESTAMP(3),
ADD COLUMN     "digestVersion" INTEGER NOT NULL DEFAULT 0;
