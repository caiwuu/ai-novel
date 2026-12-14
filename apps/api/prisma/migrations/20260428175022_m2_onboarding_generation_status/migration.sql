-- AlterTable
ALTER TABLE "WorkOnboarding" ADD COLUMN     "generationError" TEXT,
ADD COLUMN     "generationStatus" TEXT,
ADD COLUMN     "lastGeneratedAt" TIMESTAMP(3);
