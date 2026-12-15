"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiAuth } from "@/lib/api";
import { formatApiError } from "@/lib/format-error";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * 邮件里的重置链接落地页：/reset-password?token=…
 * 令牌只在提交时校验（不预检），避免把"链接是否有效"变成一个可探测的接口。
 */
export default function ResetPasswordPage() {
  // useSearchParams 必须包 Suspense，否则 next build 预渲染失败
  return (
    <Suspense fallback={null}>
      <ResetPasswordInner />
    </Suspense>
  );
}

function ResetPasswordInner() {
  const token = useSearchParams()?.get("token") ?? "";
  const [pwd, setPwd] = useState("");
  const [pwd2, setPwd2] = useState("");
  const [show, setShow] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pwd.length < 8) return setError("密码至少 8 位");
    if (pwd !== pwd2) return setError("两次输入的密码不一致");
    setSubmitting(true);
    setError(null);
    try {
      await apiAuth.resetPassword(token, pwd);
      setDone(true);
    } catch (err) {
      setError(formatApiError(err, { fallback: "重置失败，请重新申请链接" }));
    } finally {
      setSubmitting(false);
    }
  };

  const input =
    "w-full h-10 px-3 rounded-lg border border-border bg-panel text-[13px] outline-none focus:border-brand";

  return (
    <div className="flex-1 grid place-items-center p-6 bg-bg">
      <div className="w-[380px] max-w-full bg-panel rounded-2xl shadow-sm p-8">
        <h1 className="text-[22px] font-semibold tracking-tight">设置新密码</h1>
        {!token ? (
          <p className="mt-3 text-[13px] text-text-soft leading-relaxed">
            链接不完整。请从邮件里重新打开，或回到登录页重新申请。
          </p>
        ) : done ? (
          <div className="mt-4 p-4 rounded-xl bg-success/10 border border-success/30 text-[13px] text-text leading-relaxed">
            密码已更新。为了安全，所有设备上的登录都已退出，请用新密码重新登录。
          </div>
        ) : (
          <form onSubmit={submit} className="mt-5 space-y-3">
            <input
              type={show ? "text" : "password"}
              placeholder="新密码（至少 8 位）"
              value={pwd}
              onChange={(e) => setPwd(e.target.value)}
              autoComplete="new-password"
              autoFocus
              className={input}
            />
            <input
              type={show ? "text" : "password"}
              placeholder="再输一次"
              value={pwd2}
              onChange={(e) => setPwd2(e.target.value)}
              autoComplete="new-password"
              className={input}
            />
            <label className="flex items-center gap-2 text-[12px] text-text-soft select-none cursor-pointer">
              <Checkbox checked={show} onChange={setShow} size="sm" />
              显示密码
            </label>
            {error && <div className="text-[12px] text-danger">{error}</div>}
            <button
              type="submit"
              disabled={submitting || !pwd || !pwd2}
              className="w-full h-10 rounded-lg bg-brand hover:bg-brand-strong text-white text-[13.5px] font-medium disabled:bg-border disabled:text-text-mute"
            >
              {submitting ? "提交中…" : "更新密码"}
            </button>
          </form>
        )}
        <Link href="/login" className="mt-4 block text-center text-[12.5px] text-text-soft hover:text-brand">
          返回登录
        </Link>
      </div>
    </div>
  );
}
