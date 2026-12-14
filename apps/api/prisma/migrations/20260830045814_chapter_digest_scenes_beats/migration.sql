-- AlterTable
ALTER TABLE "Chapter" ADD COLUMN     "beats" JSONB,
ADD COLUMN     "scenes" TEXT[] DEFAULT ARRAY[]::TEXT[];
