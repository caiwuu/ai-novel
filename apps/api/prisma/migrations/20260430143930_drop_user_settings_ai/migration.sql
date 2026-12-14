-- 删除 UserSettings 表的 6 个 AI 模型相关字段
-- 由于前端已不再支持"用户级 BYOK"配置（v1 改为只用服务端 .env 里的 LLM_*），
-- 该字段历史数据无业务意义，直接 DROP COLUMN（含已加密 apiKey 密文）。
ALTER TABLE "UserSettings"
  DROP COLUMN IF EXISTS "aiProvider",
  DROP COLUMN IF EXISTS "aiBaseUrl",
  DROP COLUMN IF EXISTS "aiApiKeyEnc",
  DROP COLUMN IF EXISTS "aiModel",
  DROP COLUMN IF EXISTS "aiTemperature",
  DROP COLUMN IF EXISTS "aiMaxContextK";
