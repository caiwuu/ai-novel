/**
 * 把后端错误翻译成用户能读懂的中文。
 *
 * 后端有两个特性让「直接展示 message」不可行：
 *   1. class-validator 的校验失败会被 GlobalErrorFilter 归一成固定的 "Validation failed"，
 *      真正的字段级原因只存在于 details.issues 数组里（英文）。
 *   2. 业务 message 中英混杂（"work not found" / "作品不存在" 各占一半）。
 * 所以展示优先级是：字段级原因 > 错误码映射 > 中文 message > 兜底文案。
 */
import { ApiError } from "@/lib/api";
import type { ErrorCode } from "@ai-novel/shared";

/** 错误码 → 中文。错误码是稳定枚举，比 message 可靠。 */
const CODE_TEXT: Partial<Record<ErrorCode | "NETWORK_ERROR", string>> = {
  NETWORK_ERROR: "网络连接失败，请检查网络后重试",
  UNAUTHORIZED: "登录状态已失效，请重新登录",
  FORBIDDEN: "没有权限执行此操作",
  RATE_LIMITED: "操作太频繁，请稍后再试",
  PAYLOAD_TOO_LARGE: "内容过大，无法保存（单次上限 10MB）",
  INTERNAL_ERROR: "服务器出错了，请稍后重试",

  WORK_NOT_FOUND: "作品不存在或已被删除",
  CHAPTER_NOT_FOUND: "章节不存在或已被删除",
  CHARACTER_NOT_FOUND: "角色不存在或已被删除",
  WORLD_ENTRY_NOT_FOUND: "世界观条目不存在或已被删除",
  INSPIRATION_NOT_FOUND: "灵感不存在或已被删除",
  MATERIAL_NOT_FOUND: "素材不存在或已被删除",
  ONBOARDING_NOT_FOUND: "创建草稿不存在，可能已过期",
  VOLUME_NOT_FOUND: "卷不存在或已被删除",
  VOLUME_HAS_NO_FALLBACK: "作品至少要保留一个卷，无法删除最后一卷",
  ISSUE_NOT_FOUND: "该问题记录不存在",
  REPORT_NOT_FOUND: "还没有体检报告，请先运行一次全文体检",

  CHAPTER_VERSION_CONFLICT: "这一章在别处被修改过，请选择保留哪个版本",
  ONBOARDING_ALREADY_COMMITTED: "该草稿已创建过作品，无法重复提交",
  ONBOARDING_ALREADY_GENERATING: "上一次生成还没结束，请稍候",

  AI_TASK_NOT_FOUND: "该 AI 任务不存在或已过期",
  AI_TASK_CANCELLED: "任务已取消",
  AI_TASK_ALREADY_FINISHED: "任务已经结束了",
  AI_TASK_INVALID_INPUT: "AI 任务参数有误",
  AI_LLM_TIMEOUT: "AI 响应超时，请重试（内容较长时更容易超时）",
  AI_LLM_NETWORK: "无法连接 AI 服务，请检查网络或稍后重试",
  AI_LLM_RATE_LIMITED: "AI 服务繁忙（触发限流），请稍后重试",
  AI_LLM_AUTH: "AI 服务鉴权失败，请检查 API Key 配置",
  AI_LLM_INSUFFICIENT_QUOTA: "AI 服务账户余额不足",
  AI_OUTPUT_INVALID: "AI 返回的内容格式不对，请重试",
  AI_CONTEXT_TOO_LARGE: "上下文过长，请缩小选区或分段处理",
  AI_STREAM_TIMEOUT: "AI 流式输出超时，请重试",
  AI_ANALYZE_NO_DIGEST: "章节摘要尚未生成，无法体检",
  AI_ANALYZE_DEBOUNCED: "5 分钟内已经体检过了，正在展示最近一次结果",
  AI_SELECTION_REQUIRED: "请先选中要改写的文字",
  AI_SELECTION_TOO_LONG: "选中的文字太长了（上限 5000 字），请缩小选区",
  AI_HINT_REQUIRED: "请先输入改写要求",

  TOOL_KIND_INVALID: "不支持的工具类型",
  TOOL_INPUT_INVALID: "工具参数有误，请检查后重试",
  TOOL_OUTPUT_INVALID: "AI 返回的内容格式不对，请重试",
  TOOL_LLM_FAILED: "AI 生成失败，请重试",

  EXPORT_NOT_FOUND: "导出任务不存在",
  PASSWORD_RESET_UNAVAILABLE: "邮件服务暂不可用，无法发送重置邮件",
  RESET_TOKEN_INVALID: "链接已失效或已使用过，请重新申请",
  EXPORT_EXPIRED: "下载链接已过期（有效期 30 分钟），请重新导出",
  EXPORT_FILE_MISSING: "导出文件已被清理，请重新导出",
  EXPORT_EMPTY: "没有可导出的内容",

  EMAIL_ALREADY_EXISTS: "该邮箱已注册，请直接登录",
  INVALID_CREDENTIALS: "邮箱或密码错误",
  WEAK_PASSWORD: "密码强度不够，至少 8 位",
  TOKEN_EXPIRED: "登录已过期，请重新登录",
  TOKEN_INVALID: "登录状态异常，请重新登录",
  USER_SUSPENDED: "账号已被停用，请联系支持",
  AUTH_NOT_AVAILABLE: "当前是单机模式，无需登录",

  OAUTH_EMAIL_EXISTS: "该邮箱已用密码注册，请先用密码登录",
  OAUTH_STATE_INVALID: "登录校验失败，请重新发起登录",
  OAUTH_PROVIDER_ERROR: "第三方登录失败，请重试",
  OAUTH_PROVIDER_DISABLED: "该登录方式尚未开放",

  QUOTA_EXCEEDED: "今日 AI 额度已用完，请明日再来或升级套餐",
};

/** 后端字段名 → 用户看得懂的名字。 */
const FIELD_TEXT: Record<string, string> = {
  title: "标题",
  name: "名称",
  genre: "题材",
  style: "文风",
  tags: "标签",
  targetWords: "目标字数",
  status: "状态",
  oneLiner: "一句话故事",
  coreDesire: "核心欲望",
  coreObstacle: "核心阻碍",
  coreFlaw: "核心缺陷",
  coreConflict: "核心冲突",
  coreCost: "代价",
  desire: "欲望",
  obstacle: "阻碍",
  flaw: "缺陷",
  conflict: "冲突",
  cost: "代价",
  goal: "本章目标",
  summary: "摘要",
  digest: "详细摘要",
  contentJson: "正文",
  version: "版本号",
  intro: "简介",
  arc: "成长弧线",
  aliases: "别名",
  age: "年龄",
  roleType: "角色定位",
  category: "分类",
  desc: "详细描述",
  rules: "规则",
  description: "描述",
  importance: "重要度",
  plantedAt: "埋设章节",
  expectedAt: "预计回收章节",
  content: "内容",
  kind: "类型",
  step: "步骤",
  email: "邮箱",
  password: "密码",
  displayName: "昵称",
  chapterTargetWords: "章节目标字数",
  autoSaveSeconds: "自动保存间隔",
  wordCountMode: "字数统计方式",
  theme: "主题",
  limit: "每页数量",
  targetChapters: "目标章节数",
  volumeId: "所属卷",
  hint: "改写要求",
  selection: "选区",
};

const fieldName = (raw: string): string => FIELD_TEXT[raw] ?? raw;

/**
 * 把 class-validator 的单条英文 issue 翻成中文。
 * 认不出来的模式原样返回——有原文总比 "Validation failed" 强。
 */
function translateIssue(issue: string): string {
  const rules: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
    [
      /^property (\w+) should not exist$/,
      (m) => `不支持的字段「${fieldName(m[1])}」`,
    ],
    [
      /^(\w+) must be shorter than or equal to (\d+) characters$/,
      (m) => `${fieldName(m[1])}不能超过 ${m[2]} 个字`,
    ],
    [
      /^(\w+) must be longer than or equal to (\d+) characters$/,
      (m) => `${fieldName(m[1])}至少需要 ${m[2]} 个字`,
    ],
    [
      /^(\w+) must be shorter than or equal to (\d+) and longer than or equal to (\d+) characters$/,
      (m) => `${fieldName(m[1])}需要在 ${m[3]}-${m[2]} 个字之间`,
    ],
    [
      /^(\w+) must not be less than (\d+)$/,
      (m) => `${fieldName(m[1])}不能小于 ${m[2]}`,
    ],
    [
      /^(\w+) must not be greater than (\d+)$/,
      (m) => `${fieldName(m[1])}不能大于 ${m[2]}`,
    ],
    [
      /^(\w+) must contain no more than (\d+) elements$/,
      (m) => `${fieldName(m[1])}最多 ${m[2]} 项`,
    ],
    [
      /^(\w+) must be one of the following values: (.+)$/,
      (m) => `${fieldName(m[1])}只能是：${m[2]}`,
    ],
    [/^(\w+) should not be empty$/, (m) => `${fieldName(m[1])}不能为空`],
    [/^(\w+) must be an email$/, () => "请输入有效的邮箱地址"],
    [
      /^(\w+) must be an integer number$/,
      (m) => `${fieldName(m[1])}必须是整数`,
    ],
    [/^(\w+) must be a number.*$/, (m) => `${fieldName(m[1])}必须是数字`],
    [/^(\w+) must be a string$/, (m) => `${fieldName(m[1])}必须是文本`],
    [/^(\w+) must be a boolean value$/, (m) => `${fieldName(m[1])}必须是开关值`],
    [/^(\w+) must be an array$/, (m) => `${fieldName(m[1])}必须是列表`],
  ];
  for (const [re, fn] of rules) {
    const m = issue.match(re);
    if (m) return fn(m);
  }
  return issue;
}

/** message 里是否含中日韩字符——含则说明后端已经给了中文，可直接用。 */
const hasCjk = (s: string): boolean => /[\u4e00-\u9fa5]/.test(s);

export interface FormatErrorOptions {
  /** 兜底文案，例如「保存失败」「加载失败」。 */
  fallback?: string;
  /** 校验失败时最多展示几条字段级原因，默认 2。 */
  maxIssues?: number;
}

/**
 * 统一的错误文案格式化。所有面向用户的错误提示都应该走这里，
 * 不要再直接渲染 `e.message` 或 `e.code`。
 */
export function formatApiError(
  e: unknown,
  opts: FormatErrorOptions = {},
): string {
  const { fallback = "操作失败，请重试", maxIssues = 2 } = opts;

  if (!(e instanceof ApiError)) {
    if (e instanceof Error && e.message && hasCjk(e.message)) return e.message;
    return fallback;
  }

  // 校验失败：真正的原因在 details.issues 里，message 恒为 "Validation failed"
  if (e.code === "VALIDATION_FAILED") {
    const issues = e.details?.issues;
    if (Array.isArray(issues) && issues.length > 0) {
      const texts = issues
        .filter((i): i is string => typeof i === "string")
        .slice(0, maxIssues)
        .map(translateIssue);
      if (texts.length > 0) {
        const more = issues.length > maxIssues ? ` 等 ${issues.length} 项` : "";
        return texts.join("；") + more;
      }
    }
    // 没有 issues 的 400：可能是业务层自己抛的，message 可能有信息量
    if (e.message && hasCjk(e.message)) return e.message;
    return "填写的内容不符合要求，请检查后重试";
  }

  const mapped = CODE_TEXT[e.code];
  if (mapped) return mapped;
  // 未映射的 code：后端 message 是中文就用它，英文的话不如兜底文案
  if (e.message && hasCjk(e.message)) return e.message;
  return fallback;
}

/**
 * 需要在 UI 上单独展示错误码时用（例如给用户复制去反馈）。
 * 正常提示不要带上它——错误码对用户没有意义。
 */
export function errorCodeOf(e: unknown): string | null {
  return e instanceof ApiError ? e.code : null;
}
