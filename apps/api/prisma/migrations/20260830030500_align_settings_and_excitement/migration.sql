-- Chapter.excitementScore -> excitementCount
--
-- 这一列存的一直是 chapter_check 产出的 excitementCount（爽点"次数"，0-20），
-- 而列名与 讨论.md 的注释都写成了 0-10 的"强度"，导致 /outline 与 /analyze 两处
-- 按强度渲染，>10 的高潮章在散点图里直接被 viewBox 裁掉。
-- 展示口径已修正，这里补上命名。必须用 RENAME 而不是 drop+add：现有 47 行有值，
-- 强度无法从次数反算，重建只能重跑全部 LLM。
ALTER TABLE "Chapter" RENAME COLUMN "excitementScore" TO "excitementCount";

-- UserSettings.defaultChapterTarget 移除
--
-- 该字段存得进、显示"已保存"，但全仓库没有任何读取方：Chapter 表根本没有数值型
-- 目标字段（goal 是自由文本），建章逻辑也从不查它。属于"假设置"，按产品决策移除。
ALTER TABLE "UserSettings" DROP COLUMN "defaultChapterTarget";

-- autoSaveInterval：语义确定为"停笔多久后保存"（防抖秒数），区间 1-10
--
-- 旧默认值 15 秒与编辑器实际的 1.5 秒防抖差一个数量级，直接接线会让保存慢 10 倍。
-- 存量行都是默认值 15，超出新区间——不迁数据的话用户一打开设置面板，
-- 那个 15 就是个非法值，失焦即被后端拒。
ALTER TABLE "UserSettings" ALTER COLUMN "autoSaveInterval" SET DEFAULT 2;
UPDATE "UserSettings"
SET "autoSaveInterval" = 2
WHERE "autoSaveInterval" > 10 OR "autoSaveInterval" < 1;
