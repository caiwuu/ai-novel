-- AlterTable
ALTER TABLE "InspirationItem" ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'unused',
ADD COLUMN     "usedInChapterIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
