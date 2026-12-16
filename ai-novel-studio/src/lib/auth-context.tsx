/**
 * M6.4 前端 L0 登录壳：AuthContext
 *
 * 职责：
 *   1. 启动时拉一次 /auth/me，决定当前 mode（single / saas）以及登录状态
 *   2. saas 模式 + 401 → 自动跳 /login
 *   3. 暴露 login / logout / refreshUser 给业务组件
 *   4. single 模式：me 直接成功，所有 auth 操作 no-op，不挡道
 *
 * 设计要点：
 *   - 不直接调 fetch，全部走 apiAuth（统一 credentials: include）
 *   - access token 过期由 `lib/api.ts` 的请求层统一处理：401 时自动 /auth/refresh 后重试一次
 *   - "loading" 一开始为 true，所有依赖此上下文的页面拿 loading=true 时显示骨架，避免白屏闪烁
 *   - **"探测失败"与"未登录"必须分开**：后端重启或网络抖动时若把用户当未登录踢去 /login，
 *     单机模式会直接死锁——那里的登录接口返回 503 AUTH_NOT_AVAILABLE，用户再也回不来
 */
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useRouter, usePathname } from "next/navigation";
import { apiAuth, ApiError, type MeResponse } from "./api";
import type { AuthChallengeProof } from "@ai-novel/shared";

interface AuthContextValue {
  user: MeResponse | null;
  /** 是否还在做首次 /me 探测 */
  loading: boolean;
  /** 探测因网络 / 5xx 失败（区别于"确定未登录"）。此时不能跳登录页 */
  unreachable: boolean;
  /** 是否单机模式（用于 UI 隐藏登录入口、用户菜单等） */
  isSingleMode: boolean;
  /** 触发登录；成功后写入 user */
  login: (
    email: string,
    password: string,
    remember: boolean,
    proof?: AuthChallengeProof,
  ) => Promise<void>;
  /** 触发注册（后端已同步签发登录态并刷新 user） */
  register: (
    email: string,
    password: string,
    displayName?: string,
    proof?: AuthChallengeProof,
  ) => Promise<void>;
  /** 触发退出；成功后清 user 并跳 /login */
  logout: () => Promise<void>;
  /** 重新拉 me（如设置页改完资料后） */
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** 不强制 redirect 的页面（saas 模式下未登录也能访问） */
const PUBLIC_PATHS = new Set<string>(["/login", "/reset-password"]);

export function AuthProvider({ children }: { children: ReactNode }): ReactNode {
  const [user, setUser] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [unreachable, setUnreachable] = useState<boolean>(false);
  const router = useRouter();
  const pathname = usePathname();

  const fetchMe = useCallback(async (): Promise<MeResponse | null> => {
    try {
      const me = await apiAuth.me();
      setUser(me);
      setUnreachable(false);
      return me;
    } catch (e) {
      // 401 = 确定未登录（请求层已自动尝试过一次 refresh），可以安全地引导去登录
      if (e instanceof ApiError && e.status === 401) {
        setUser(null);
        setUnreachable(false);
        return null;
      }
      // 网络错误 / 5xx = 服务不可达。这里**不能**清空 user 后跳登录：
      // 单机模式的登录页是死路（后端返回 AUTH_NOT_AVAILABLE），用户将无法回到应用
      setUnreachable(true);
      return null;
    }
  }, []);

  // 首次挂载：拉一次 me 探测 mode + 当前登录态
  useEffect(() => {
    void fetchMe().finally(() => setLoading(false));
  }, [fetchMe]);

  const retryProbe = useCallback(() => {
    setLoading(true);
    void fetchMe().finally(() => setLoading(false));
  }, [fetchMe]);

  // 确定未登录 + 当前不在 public 页面 → 跳 /login。
  // 服务不可达时不跳（见上），交给下面的重试界面。
  useEffect(() => {
    if (loading || unreachable) return;
    if (
      !user &&
      pathname &&
      !PUBLIC_PATHS.has(pathname) &&
      !pathname.startsWith("/k/")
    ) {
      // 带上 query：作品内页面全靠 ?work= 定位，只回传 pathname 的话
      // 登录后会落到一个缺参数的空页面
      const search =
        typeof window === "undefined" ? "" : window.location.search;
      router.replace(`/login?next=${encodeURIComponent(pathname + search)}`);
    }
  }, [loading, unreachable, user, pathname, router]);

  const login = useCallback(
    async (
      email: string,
      password: string,
      remember: boolean,
      proof?: AuthChallengeProof,
    ) => {
      const r = await apiAuth.login({ email, password, remember, ...proof });
      setUser(r.user);
    },
    [],
  );

  const register = useCallback(
    async (
      email: string,
      password: string,
      displayName?: string,
      proof?: AuthChallengeProof,
    ) => {
      await apiAuth.register({ email, password, displayName, ...proof });
      await fetchMe();
    },
    [fetchMe],
  );

  const logout = useCallback(async () => {
    try {
      await apiAuth.logout();
    } catch (e) {
      // 即便后端 logout 失败也清前端态（cookie 过期等）
      // eslint-disable-next-line no-console
      console.warn("[auth] logout failed:", e);
    }
    setUser(null);
    router.replace("/login");
  }, [router]);

  const refreshUser = useCallback(async () => {
    await fetchMe();
  }, [fetchMe]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      unreachable,
      isSingleMode: user?.mode === "single",
      login,
      register,
      logout,
      refreshUser,
    }),
    [user, loading, unreachable, login, register, logout, refreshUser],
  );

  const isPublicPath =
    !pathname || PUBLIC_PATHS.has(pathname) || pathname.startsWith("/k/");
  const blockProtectedUi = !isPublicPath && (loading || !user);

  return (
    <AuthContext.Provider value={value}>
      {unreachable && !loading ? (
        <ServiceUnreachable onRetry={retryProbe} />
      ) : blockProtectedUi ? (
        <AuthGateSplash />
      ) : (
        children
      )}
    </AuthContext.Provider>
  );
}

/**
 * 鉴权探测或跳转 /login 期间的极简占位屏：
 * 避免未登录用户访问 / 等受保护页面时先闪现一帧已登录工作台再跳走。
 */
function AuthGateSplash(): ReactNode {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-bg">
      <div className="flex flex-col items-center gap-3">
        <div className="w-7 h-7 rounded-full border-2 border-border border-t-brand animate-spin" />
        <span className="text-[12.5px] text-text-mute">正在验证登录状态…</span>
      </div>
    </div>
  );
}

/**
 * 服务不可达时的全屏兜底。挡住 children 是刻意的：后端没起来的话，
 * 每个页面都会各自弹一遍自己的加载失败，反而看不出真正的原因。
 */
function ServiceUnreachable({ onRetry }: { onRetry: () => void }): ReactNode {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-bg px-6">
      <div className="max-w-sm text-center">
        <div className="text-[15px] font-semibold text-text">
          无法连接到服务
        </div>
        <p className="mt-2 text-[13px] leading-relaxed text-text-mute">
          后端服务可能正在重启，或网络暂时中断。你的本地编辑不会因此丢失。
        </p>
        <button
          onClick={onRetry}
          className="mt-5 h-9 rounded-lg bg-brand px-5 text-[12.5px] font-medium text-white transition-colors hover:bg-brand-strong"
        >
          重新连接
        </button>
      </div>
    </div>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within <AuthProvider>");
  }
  return ctx;
}
