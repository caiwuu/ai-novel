-- wordCountMode 枚举统一为 cjk_strict | char（计数引擎只认这两个）。
-- 旧的 "mixed" 从来没有被执行过，存量值归位到默认口径。
UPDATE "UserSettings" SET "wordCountMode" = 'cjk_strict' WHERE "wordCountMode" NOT IN ('cjk_strict', 'char');
