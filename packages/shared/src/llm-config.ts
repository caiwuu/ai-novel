/**
 * LLM 网关的通用配置解析（worker 与 api 的两个 OpenAI 兼容客户端共用，避免两边口径漂移）。
 *
 * LLM_EXTRA_HEADERS：JSON 对象，每次请求额外带上的头。值里的 {{session_id}} 换成进程级会话 ID。
 *   占位符用 {{…}} 而不是 ${…}：Prisma Client 初始化时会用 dotenv-expand 读 .env 并把展开后的值
 *   写进 process.env，${session_id} 会被展开成空串（api 进程实测）。${…} 仍兼容，但 .env 里请用 {{…}}。
 *   例：OpenCode Go 需要 {"x-opencode-session":"${session_id}","User-Agent":"..."}
 *   认证头（Authorization）不能在这里覆盖——它由 LLM_API_KEY 决定。
 * LLM_THINKING：off | on | 不设。DeepSeek V4 一类推理模型默认会先"思考"，
 *   思考 token 计入 max_tokens：我们给短续写只留 200 token，开着思考就可能一个正文字都出不来。
 *   off → 发 thinking:{type:"disabled"}；on → 发 enabled；不设 → 不发（兼容不认这个字段的服务）。
 */
export function parseLlmExtraHeaders(raw: string | undefined | null, sessionId: string): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new Error("LLM_EXTRA_HEADERS 不是合法 JSON");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("LLM_EXTRA_HEADERS 必须是 JSON 对象");
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (!k.trim() || /^(authorization|x-api-key)$/i.test(k.trim())) continue;
    const val = String(v).replace(/\$\{(session_id|conversation_id)\}|\{\{\s*(session_id|conversation_id)\s*\}\}/g, sessionId);
    // 空值的头发出去只会让网关报"缺少某某头"，比不发更难排查
    if (!val.trim()) throw new Error(`LLM_EXTRA_HEADERS 中 ${k} 的值为空（若用了 \${session_id}，请改成 {{session_id}}）`);
    out[k.trim()] = val;
  }
  return out;
}

export function llmThinkingField(mode: string | undefined | null): { thinking?: { type: "enabled" | "disabled" } } {
  const m = (mode ?? "").trim().toLowerCase();
  if (m === "off" || m === "disabled" || m === "0" || m === "false") return { thinking: { type: "disabled" } };
  if (m === "on" || m === "enabled" || m === "1" || m === "true") return { thinking: { type: "enabled" } };
  return {};
}
