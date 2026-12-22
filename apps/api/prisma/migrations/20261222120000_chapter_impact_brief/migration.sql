-- 改动影响：每章梗概缓存，按正文哈希判断是否过期
ALTER TABLE "Chapter" ADD COLUMN "impactBrief" TEXT;
ALTER TABLE "Chapter" ADD COLUMN "impactBriefHash" TEXT;
