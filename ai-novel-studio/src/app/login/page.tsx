"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  IconLogo,
  IconMail,
  IconLock,
  IconEye,
  IconEyeOff,
  IconArrowRight,
  IconGoogle,
  IconGithub,
  IconFeather,
  IconSparkle,
  IconCheck,
} from "@/components/icons";
import { useAuth } from "@/lib/auth-context";
import { ApiError, apiAuth } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { Checkbox } from "@/components/ui/checkbox";
import { AuthSecurityVerify } from "@/components/AuthSecurityVerify";
import type { AuthChallengeProof } from "@ai-novel/shared";

type Tab = "login" | "register" | "forgot";

/**
 * `?next=` 来自 URL，直接拿去跳转等于开放重定向（`?next=https://evil.com`）。
 * 只放行站内绝对路径：必须以单个 `/` 开头，排除 `//host` 与 `/\host` 这两种
 * 会被浏览器解析成协议相对地址的写法。与后端 OAuth 的 next 校验保持同一套规则。
 */
const MAX_NEXT_LENGTH = 256;

function safeNext(raw: string | null | undefined): string {
  if (!raw) return "/";
  if (raw.length > MAX_NEXT_LENGTH) return "/";
  if (!raw.startsWith("/")) return "/";
  if (raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  return raw;
}

/** 与后端 `@IsEmail()` 大致同口径；只求在提交前拦住明显的手误 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const isValidEmail = (v: string) => EMAIL_RE.test(v.trim());

/** 后端 `@MinLength(8)`。前端提前说清楚，别让用户填完才被拒 */
const PASSWORD_MIN = 8;

export default function LoginPage() {
  // useSearchParams 需要 Suspense 边界（生产构建静态预渲染要求）
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}

function LoginPageInner() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();

  // 已登录 / 单机模式 → 自动跳首页（或 next 参数指定的页）
  useEffect(() => {
    if (loading) return;
    if (user) {
      router.replace(safeNext(searchParams?.get("next")));
    }
  }, [loading, user, router, searchParams]);

  if (loading) {
    // 首次探测 me 期间显示一个低调骨架，避免出现一瞬登录页又跳走的闪烁
    return (
      <div className="flex-1 min-h-0 grid place-items-center bg-bg text-text-mute text-[13px]">
        正在加载…
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 grid grid-cols-[1.05fr_1fr] bg-bg overflow-hidden">
      <BrandPanel />
      <FormPanel />
    </div>
  );
}

// ---------- 左侧品牌 ----------
function BrandPanel() {
  return (
    <div className="relative overflow-hidden bg-gradient-to-br from-[#3b2db8] via-brand to-[#8a5cf5] text-white hidden md:flex flex-col">
      {/* 装饰光晕 */}
      <div
        className="absolute -top-20 -left-20 w-80 h-80 rounded-full opacity-50 blur-3xl"
        style={{
          background:
            "radial-gradient(closest-side, rgba(255,255,255,0.5), transparent 70%)",
        }}
      />
      <div
        className="absolute bottom-0 right-0 w-96 h-96 rounded-full opacity-40 blur-3xl"
        style={{
          background:
            "radial-gradient(closest-side, rgba(255,180,220,0.55), transparent 70%)",
        }}
      />

      {/* Logo */}
      <div className="relative z-10 flex items-center gap-2.5 px-10 pt-9">
        <div className="w-9 h-9 rounded-xl bg-white/20 backdrop-blur grid place-items-center">
          <IconLogo width={18} height={18} />
        </div>
        <span className="font-semibold text-[16px] tracking-tight">
          AI 小说工坊
        </span>
      </div>

      {/* 主视觉 */}
      <div className="relative z-10 flex-1 flex flex-col justify-center px-10">
        <div className="text-[40px] leading-[1.15] font-semibold tracking-tight">
          让 AI 陪你
          <br />
          写完那本想写很久的小说。
        </div>
        <p className="text-white/80 mt-4 text-[14px] leading-relaxed max-w-[440px]">
          写、构思、分析三态循环。
          <br />
          AI 是助手，不是替你下决定的那个人。
        </p>

        {/* 特性列表 */}
        <div className="mt-10 space-y-3 max-w-[420px]">
          <Feature text="带 AI 改写气泡的富文本编辑器" />
          <Feature text="人物一致性 / 世界观自动校验" />
          <Feature text="节奏曲线 / 冲突热力 / 爽点分布体检" />
          <Feature text="OpenAI 兼容协议，自由切换模型" />
        </div>

        {/* 装饰画笔 */}
        <div className="absolute right-10 bottom-12 hidden xl:block">
          <div className="relative">
            <div
              className="absolute -inset-10 blur-2xl rounded-full"
              style={{
                background:
                  "radial-gradient(closest-side, rgba(255,255,255,0.45), transparent 70%)",
              }}
            />
            <div className="relative w-44 h-44 rounded-full bg-white/15 backdrop-blur grid place-items-center border border-white/20">
              <IconFeather width={72} height={72} />
            </div>
            <div className="absolute -top-2 -right-2 w-10 h-10 rounded-xl bg-white/95 text-brand grid place-items-center shadow-lg">
              <IconSparkle width={18} height={18} />
            </div>
          </div>
        </div>
      </div>

      {/* 底部 */}
      <div className="relative z-10 px-10 pb-7 text-[12px] text-white/70">
        © 2026 AI 小说工坊 · 你写故事，我陪你走完。
      </div>
    </div>
  );
}

function Feature({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2.5 text-[13px] text-white/90">
      <span className="w-5 h-5 rounded-full bg-white/20 backdrop-blur grid place-items-center">
        <IconCheck width={12} height={12} />
      </span>
      {text}
    </div>
  );
}

// ---------- 右侧表单 ----------
function FormPanel() {
  const [tab, setTab] = useState<Tab>("login");
  const searchParams = useSearchParams();
  // OAuth callback 失败时后端 302 到 /login?error=<code>&email=<可选>
  const oauthError = searchParams?.get("error");
  const oauthErrorEmail = searchParams?.get("email");
  // 邮箱提到这一层：注册失败要切回登录 tab 并把邮箱带过去，
  // 否则用户得手动重敲一遍——而他刚刚才被告知"账号其实建好了"。
  // OAUTH_EMAIL_EXISTS 回跳时后端也会带上邮箱，同样直接填好
  const [email, setEmail] = useState(() => oauthErrorEmail ?? "");
  const [handoff, setHandoff] = useState<string | null>(null);

  const switchToLogin = (prefill: string, message: string) => {
    setEmail(prefill);
    setHandoff(message);
    setTab("login");
  };

  return (
    <div className="flex flex-col bg-panel">
      {/* 顶部 mobile logo */}
      <div className="md:hidden h-14 px-5 flex items-center gap-2 border-b border-border">
        <div className="w-7 h-7 rounded-lg bg-brand text-white grid place-items-center">
          <IconLogo width={16} height={16} />
        </div>
        <span className="font-semibold text-[15px]">AI 小说工坊</span>
      </div>

      <div
        className="flex-1 flex justify-center items-start px-6 pt-[clamp(36px,10vh,108px)] pb-10 overflow-y-auto"
        style={{ scrollbarGutter: "stable" }}
      >
        <div className="w-full max-w-[400px]">
          {oauthError && (
            <OAuthErrorBanner code={oauthError} email={oauthErrorEmail} />
          )}
          {/* tabs */}
          <div className="flex items-center gap-1 mb-7 bg-bg p-1 rounded-lg w-fit">
            {[
              { id: "login", label: "登录" },
              { id: "register", label: "注册" },
            ].map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => {
                    setHandoff(null);
                    setTab(t.id as Tab);
                  }}
                  className={`px-4 h-8 rounded-md text-[13px] transition-colors ${
                    active
                      ? "bg-panel text-text font-medium shadow-sm"
                      : "text-text-soft hover:text-text"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {tab === "login" && (
            <LoginForm
              email={email}
              onEmailChange={setEmail}
              notice={handoff}
              onForgot={() => {
                setHandoff(null);
                setTab("forgot");
              }}
            />
          )}
          {tab === "register" && (
            <RegisterForm
              email={email}
              onEmailChange={setEmail}
              onSwitchToLogin={switchToLogin}
            />
          )}
          {tab === "forgot" && <ForgotForm onBack={() => setTab("login")} />}

          {tab !== "forgot" && <OAuthSection />}
        </div>
      </div>
    </div>
  );
}

function LoginForm({
  email,
  onEmailChange,
  notice,
  onForgot,
}: {
  email: string;
  onEmailChange: (v: string) => void;
  /** 从注册流程转交过来的说明（例如"账号已建好，请登录"） */
  notice: string | null;
  onForgot: () => void;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login } = useAuth();
  const [pwd, setPwd] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [remember, setRemember] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailTouched, setEmailTouched] = useState(false);
  const [proof, setProof] = useState<AuthChallengeProof | null>(null);
  const [verifyResetKey, setVerifyResetKey] = useState(0);
  const redirectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 单机模式分支里的延时跳转如果不清理，用户 800ms 内切走会被强行拽回首页
  useEffect(
    () => () => {
      if (redirectTimer.current) clearTimeout(redirectTimer.current);
    },
    [],
  );

  const emailInvalid = emailTouched && email.length > 0 && !isValidEmail(email);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidEmail(email)) {
      setEmailTouched(true);
      setError("请输入有效的邮箱地址");
      return;
    }
    if (!proof) {
      setError("请先完成安全验证");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await login(email, pwd, remember, proof);
      router.replace(safeNext(searchParams?.get("next")));
    } catch (e) {
      setVerifyResetKey((k) => k + 1);
      if (e instanceof ApiError && e.code === "AUTH_NOT_AVAILABLE") {
        // 单机模式访问到了 /login——理论上 useAuth 已经把 user 填上了，会被外层跳走
        setError("当前为单机模式，无需登录，正在跳转…");
        redirectTimer.current = setTimeout(() => router.replace("/"), 800);
      } else {
        setError(formatApiError(e, { fallback: "登录失败，请重试" }));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <h1 className="text-[24px] font-semibold tracking-tight">欢迎回来</h1>
      <p className="text-[13px] text-text-soft mt-1.5">
        登录账号继续你的创作之旅
      </p>

      {notice && (
        <div className="mt-5 px-3 py-2 rounded-lg bg-warn/10 border border-warn/30 text-[12.5px] text-text leading-relaxed">
          {notice}
        </div>
      )}

      <div className="mt-7 space-y-3">
        <div>
          <Input
            icon={<IconMail width={14} height={14} />}
            type="email"
            placeholder="邮箱地址"
            value={email}
            onChange={onEmailChange}
            onBlur={() => setEmailTouched(true)}
            invalid={emailInvalid}
          />
          {emailInvalid && (
            <div className="mt-1 text-[11.5px] text-danger">
              邮箱格式不正确，例如 you@example.com
            </div>
          )}
        </div>
        <Input
          icon={<IconLock width={14} height={14} />}
          type={showPwd ? "text" : "password"}
          placeholder="密码"
          value={pwd}
          onChange={setPwd}
          rightIcon={
            <button
              type="button"
              onClick={() => setShowPwd((v) => !v)}
              aria-label={showPwd ? "隐藏密码" : "显示密码"}
              title={showPwd ? "隐藏密码" : "显示密码"}
              className="text-text-mute hover:text-text"
            >
              {showPwd ? (
                <IconEyeOff width={14} height={14} />
              ) : (
                <IconEye width={14} height={14} />
              )}
            </button>
          }
        />
      </div>

      <div className="mt-3 flex items-center justify-between text-[12.5px]">
        <label className="flex items-center gap-2 cursor-pointer text-text-soft hover:text-text">
          <Checkbox
            checked={remember}
            onChange={setRemember}
            size="sm"
          />
          记住我
        </label>
        <button
          type="button"
          onClick={onForgot}
          className="text-brand hover:underline"
        >
          忘记密码？
        </button>
      </div>

      <div className="mt-4">
        <AuthSecurityVerify resetKey={verifyResetKey} onChange={setProof} />
      </div>

      {error && (
        <div className="mt-4 px-3 py-2 rounded-lg bg-danger/10 border border-danger/30 text-[12.5px] text-danger">
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={submitting || !email || !pwd || !proof}
        className="mt-5 w-full flex items-center justify-center gap-1.5 h-10 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13.5px] font-medium shadow-sm transition-colors disabled:bg-border disabled:text-text-mute disabled:cursor-not-allowed"
      >
        {submitting ? "登录中…" : "登录"}
        {!submitting && <IconArrowRight width={14} height={14} />}
      </button>
    </form>
  );
}

function RegisterForm({
  email,
  onEmailChange,
  onSwitchToLogin,
}: {
  email: string;
  onEmailChange: (v: string) => void;
  onSwitchToLogin: (prefill: string, message: string) => void;
}) {
  const router = useRouter();
  const { register } = useAuth();
  const [pwd, setPwd] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [agree, setAgree] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailTouched, setEmailTouched] = useState(false);
  const [proof, setProof] = useState<AuthChallengeProof | null>(null);
  const [verifyResetKey, setVerifyResetKey] = useState(0);
  const redirectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (redirectTimer.current) clearTimeout(redirectTimer.current);
    },
    [],
  );

  const strength = passwordStrength(pwd);
  const emailInvalid = emailTouched && email.length > 0 && !isValidEmail(email);
  const pwdTooShort = pwd.length > 0 && pwd.length < PASSWORD_MIN;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidEmail(email)) {
      setEmailTouched(true);
      setError("请输入有效的邮箱地址");
      return;
    }
    if (!proof) {
      setError("请先完成安全验证");
      return;
    }
    setError(null);
    setSubmitting(true);

    // 后端注册成功后会直接签发会话 cookie，无需再二次调登录接口
    try {
      await register(email, pwd, displayName.trim() || undefined, proof);
      router.replace("/");
    } catch (e) {
      setSubmitting(false);
      setVerifyResetKey((k) => k + 1);
      if (e instanceof ApiError && e.code === "EMAIL_ALREADY_EXISTS") {
        onSwitchToLogin(email, "该邮箱已注册，直接登录即可。");
      } else if (e instanceof ApiError && e.code === "AUTH_NOT_AVAILABLE") {
        setError("当前为单机模式，无需注册，正在跳转…");
        redirectTimer.current = setTimeout(() => router.replace("/"), 800);
      } else {
        setError(formatApiError(e, { fallback: "注册失败，请重试" }));
      }
      return;
    }
  };

  return (
    <form onSubmit={submit}>
      <h1 className="text-[24px] font-semibold tracking-tight">创建账号</h1>
      <p className="text-[13px] text-text-soft mt-1.5">
        免费试用，所有功能 14 天无限制体验
      </p>

      <div className="mt-7 space-y-3">
        <div>
          <Input
            icon={<IconMail width={14} height={14} />}
            type="email"
            placeholder="邮箱地址"
            value={email}
            onChange={onEmailChange}
            onBlur={() => setEmailTouched(true)}
            invalid={emailInvalid}
          />
          {emailInvalid && (
            <div className="mt-1 text-[11.5px] text-danger">
              邮箱格式不正确，例如 you@example.com
            </div>
          )}
        </div>
        <div>
          <Input
            icon={<IconLock width={14} height={14} />}
            type={showPwd ? "text" : "password"}
            placeholder={`密码（至少 ${PASSWORD_MIN} 位）`}
            value={pwd}
            onChange={setPwd}
            rightIcon={
              <button
                type="button"
                onClick={() => setShowPwd((v) => !v)}
                aria-label={showPwd ? "隐藏密码" : "显示密码"}
                title={showPwd ? "隐藏密码" : "显示密码"}
                className="text-text-mute hover:text-text"
              >
                {showPwd ? (
                  <IconEyeOff width={14} height={14} />
                ) : (
                  <IconEye width={14} height={14} />
                )}
              </button>
            }
          />
          {pwd.length > 0 && <PasswordMeter strength={strength} />}
          {pwdTooShort && (
            <div className="mt-1 text-[11.5px] text-warn">
              还差 {PASSWORD_MIN - pwd.length} 位才够 {PASSWORD_MIN} 位
            </div>
          )}
        </div>
        {/* 昵称可选：不填的话 TopBar 与头像只能拿邮箱前缀凑合 */}
        <Input
          icon={<IconFeather width={14} height={14} />}
          type="text"
          placeholder="昵称（选填，之后可改）"
          value={displayName}
          onChange={setDisplayName}
        />
      </div>

      <label className="mt-4 flex items-start gap-2 text-[12px] text-text-soft cursor-pointer">
        <Checkbox
          checked={agree}
          onChange={setAgree}
          size="sm"
          className="mt-0.5"
        />
        {/* 条款文档还没写，就不能做成看着能点、点了没反应的链接 */}
        <span>
          我已阅读并同意服务条款与隐私政策
          <span className="text-text-mute">（文档编写中，上线前会补齐）</span>
        </span>
      </label>

      <div className="mt-4">
        <AuthSecurityVerify resetKey={verifyResetKey} onChange={setProof} />
      </div>

      {error && (
        <div className="mt-3 px-3 py-2 rounded-lg bg-danger/10 border border-danger/30 text-[12.5px] text-danger">
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={
          submitting || !email || pwd.length < PASSWORD_MIN || !agree || !proof
        }
        className="mt-5 w-full flex items-center justify-center gap-1.5 h-10 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13.5px] font-medium shadow-sm transition-colors disabled:bg-border disabled:text-text-mute disabled:cursor-not-allowed"
      >
        {submitting ? "创建中…" : "创建账号"}
        {!submitting && <IconArrowRight width={14} height={14} />}
      </button>
    </form>
  );
}

/**
 * 邮件重置尚未接入（后端无邮件服务，见讨论.md §待定）。
 * 之前这里是"假发送成功"——文案声称已发邮件并提示"重新发送"，
 * 但既没有 API 调用也没有重发按钮。改为诚实说明，避免用户干等收件箱。
 */
function ForgotForm({ onBack }: { onBack: () => void }) {
  // null = 还在问服务器；邮件服务没配时诚实说明，不给一个点了也收不到信的表单
  const [available, setAvailable] = useState<boolean | null>(null);
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    apiAuth
      .capabilities()
      .then((c) => alive && setAvailable(c.passwordReset))
      .catch(() => alive && setAvailable(false));
    return () => {
      alive = false;
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!EMAIL_RE.test(email.trim())) {
      setError("请输入有效的邮箱地址");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiAuth.forgotPassword(email.trim());
      setSent(true);
    } catch (err) {
      setError(formatApiError(err, { fallback: "发送失败，请稍后再试" }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <h1 className="text-[24px] font-semibold tracking-tight">重置密码</h1>
      <p className="text-[13px] text-text-soft mt-1.5">
        {available === false ? "邮件重置暂不可用" : "输入注册邮箱，我们会发送一封重置链接"}
      </p>

      {available === false && (
        <div className="mt-6 p-4 rounded-xl bg-warn/10 border border-warn/30 text-[12.5px] text-text leading-relaxed">
          这台服务器没有配置邮件服务（SMTP），无法发送重置邮件。
          <div className="mt-1.5 text-text-soft">
            请联系部署者协助重置；部署者在服务端配置 SMTP_HOST 等变量后，这里会自动开放。
          </div>
        </div>
      )}

      {available && !sent && (
        <form onSubmit={submit} className="mt-6 space-y-3">
          <Input
            icon={<IconMail width={14} height={14} />}
            type="email"
            placeholder="注册邮箱"
            value={email}
            onChange={setEmail}
          />
          {error && <div className="text-[12px] text-danger">{error}</div>}
          <button
            type="submit"
            disabled={submitting || !email}
            className="w-full flex items-center justify-center gap-1.5 h-10 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13.5px] font-medium shadow-sm transition-colors disabled:bg-border disabled:text-text-mute disabled:cursor-not-allowed"
          >
            {submitting ? "发送中…" : "发送重置链接"}
          </button>
        </form>
      )}

      {sent && (
        <div className="mt-6 p-4 rounded-xl bg-success/10 border border-success/30 text-[12.5px] text-text leading-relaxed">
          如果 {email.trim()} 已注册，几分钟内会收到一封重置邮件，链接 30 分钟内有效。
          <div className="mt-1.5 text-text-soft">没收到的话，看看垃圾邮件箱；一分钟后可以重新发送。</div>
          <button
            type="button"
            onClick={() => setSent(false)}
            className="mt-2 text-brand hover:underline"
          >
            重新发送
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={onBack}
        className="mt-4 w-full h-10 rounded-lg text-[13px] text-text-soft hover:bg-bg hover:text-text transition-colors"
      >
        返回登录
      </button>
    </div>
  );
}

/**
 * OAuth callback 后的错误提示。
 * - OAUTH_EMAIL_EXISTS：最复杂——告诉用户该邮箱已用密码注册，登录后可在设置里绑定
 *   （MVP 阶段没做绑定 UI，只先把"为什么失败"解释清楚）
 * - OAUTH_STATE_INVALID：基本只在 5 分钟超时 / 多 tab 互相挤掉时出现，给个统一提示
 * - OAUTH_PROVIDER_DISABLED：开发期没配 client_id 才会出，提示去管理员/部署文档
 * - OAUTH_PROVIDER_ERROR：上游返错（用户取消授权/网络），简单提示重试
 * - USER_SUSPENDED：账号已停用
 * - AUTH_NOT_AVAILABLE：单机部署根本没有 OAuth
 */
function OAuthErrorBanner({
  code,
  email,
}: {
  code: string;
  email: string | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // 关掉提示不该顺手丢掉 next——用户原本要去的页面还得跳回去
  const dismiss = () => {
    const params = new URLSearchParams(searchParams?.toString() ?? "");
    params.delete("error");
    params.delete("email");
    const qs = params.toString();
    router.replace(qs ? `/login?${qs}` : "/login");
  };
  let title = "第三方登录失败";
  let detail = "请稍后重试，或改用邮箱密码登录。";
  switch (code) {
    case "OAUTH_EMAIL_EXISTS":
      title = "该邮箱已用密码注册";
      detail = email
        ? `${email} 已存在对应的账号。请先用密码登录，登录后可在设置里绑定第三方账号。`
        : "请先用密码登录，登录后可在设置里绑定第三方账号。";
      break;
    case "OAUTH_STATE_INVALID":
      title = "授权链接已失效";
      detail = "可能在多个标签里同时点击了登录，或停留过久。请重试。";
      break;
    case "OAUTH_PROVIDER_DISABLED":
      title = "第三方登录暂未开放";
      detail = "该平台尚未配置，先用邮箱密码注册吧。";
      break;
    case "OAUTH_PROVIDER_ERROR":
      title = "授权未完成";
      detail = "你取消了授权，或网络异常。请重试。";
      break;
    case "USER_SUSPENDED":
      title = "账号已停用";
      detail = "如有疑问，请联系支持。";
      break;
    case "AUTH_NOT_AVAILABLE":
      title = "当前是单机模式";
      detail = "单机部署不需要登录，也没有第三方账号可绑定，回到首页即可开始写作。";
      break;
  }
  return (
    <div className="mb-5 px-3.5 py-3 rounded-lg bg-warn/10 border border-warn/30">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium text-text">{title}</div>
          <div className="text-[12px] text-text-soft mt-1 leading-relaxed">
            {detail}
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="text-[11.5px] text-text-mute hover:text-text shrink-0 mt-0.5"
          aria-label="关闭"
        >
          ✕
        </button>
      </div>
    </div>
  );
}

function OAuthSection() {
  const searchParams = useSearchParams();
  // 让 OAuth 走完一圈后跳回原本想去的页（兼容 /login?next=/works/...）
  const next = safeNext(searchParams?.get("next"));
  // 整页跳转有几百毫秒空窗，不给反馈用户会以为按钮没响应而连点
  const [pending, setPending] = useState<"google" | "github" | null>(null);

  /**
   * 直跳后端 /api/v1/auth/oauth/:provider，让它 302 到 provider 授权页。
   * 不能用 fetch，因为浏览器要随重定向走完整流程，最终落到前端首页。
   * 用 window.location.assign 而不是 router.push：后者只接受站内路径。
   */
  const startOAuth = (provider: "google" | "github") => {
    setPending(provider);
    // api.ts 里 NEXT_PUBLIC_API_BASE_URL 默认就含 /api/v1 前缀；这里复用同一份配置避免漂移
    const base =
      process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
    // base 可能是相对路径（Docker 同源部署 /api/v1）→ 需要 origin 兜底
    const u = new URL(
      `${base.replace(/\/$/, "")}/auth/oauth/${provider}`,
      window.location.origin,
    );
    if (next && next !== "/") u.searchParams.set("next", next);
    window.location.assign(u.toString());
  };

  return (
    <div className="mt-7">
      <div className="flex items-center gap-3 text-[11.5px] text-text-mute">
        <span className="flex-1 h-px bg-border" />
        或使用第三方账号
        <span className="flex-1 h-px bg-border" />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <OAuthButton
          icon={<IconGoogle width={16} height={16} />}
          label={pending === "google" ? "跳转中…" : "Google"}
          disabled={pending !== null}
          onClick={() => startOAuth("google")}
        />
        <OAuthButton
          icon={<IconGithub width={16} height={16} />}
          label={pending === "github" ? "跳转中…" : "GitHub"}
          disabled={pending !== null}
          onClick={() => startOAuth("github")}
        />
      </div>
    </div>
  );
}

function OAuthButton({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      type="button"
      disabled={disabled}
      className="flex items-center justify-center gap-1.5 h-10 rounded-lg border border-border bg-panel hover:border-brand hover:bg-brand-50/40 text-[12.5px] text-text-soft hover:text-text transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:border-border"
    >
      {icon}
      {label}
    </button>
  );
}

function Input({
  icon,
  rightIcon,
  type,
  placeholder,
  value,
  onChange,
  onBlur,
  invalid,
}: {
  icon: React.ReactNode;
  rightIcon?: React.ReactNode;
  type: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  invalid?: boolean;
}) {
  return (
    <label
      className={`flex items-center gap-2.5 h-10 px-3.5 rounded-lg bg-bg border transition-colors ${
        invalid
          ? "border-danger/50 focus-within:border-danger"
          : "border-transparent focus-within:border-brand"
      } focus-within:bg-panel`}
    >
      <span className="text-text-mute">{icon}</span>
      <input
        type={type}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        aria-invalid={invalid || undefined}
        className="flex-1 bg-transparent outline-none text-[13.5px] placeholder:text-text-mute"
      />
      {rightIcon}
    </label>
  );
}

function passwordStrength(pwd: string): 0 | 1 | 2 | 3 {
  if (pwd.length === 0) return 0;
  let score = 0;
  if (pwd.length >= 8) score++;
  if (/[A-Z]/.test(pwd) && /[a-z]/.test(pwd)) score++;
  if (/\d/.test(pwd) && /[^A-Za-z0-9]/.test(pwd)) score++;
  return Math.min(score, 3) as 0 | 1 | 2 | 3;
}

function PasswordMeter({ strength }: { strength: 0 | 1 | 2 | 3 }) {
  const labels = ["太短", "弱", "中", "强"];
  const colors = ["bg-danger", "bg-warn", "bg-yellow-400", "bg-success"];
  return (
    <div className="mt-1.5 flex items-center gap-2">
      <div className="flex-1 flex gap-1">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className={`flex-1 h-1 rounded-full transition-colors ${
              i < strength ? colors[strength] : "bg-bg"
            }`}
          />
        ))}
      </div>
      <span className="text-[10.5px] text-text-mute w-8 text-right">
        {labels[strength]}
      </span>
    </div>
  );
}
