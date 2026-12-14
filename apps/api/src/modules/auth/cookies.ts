/**
 * §10.2 / D9 cookie 名 + 设置。
 *
 * 集中管理避免散落，前端无需感知 cookie 名（因为 httpOnly）。
 */
import type { Response, CookieOptions } from "express";

export const ACCESS_COOKIE = "an_access";
export const REFRESH_COOKIE = "an_refresh";

const ACCESS_PATH = "/api/v1";
const REFRESH_PATH = "/api/v1/auth"; // refresh 只在 /auth/* 路径上带，减少不必要传输

const isProd = process.env.NODE_ENV === "production";

function baseOptions(maxAgeMs: number, path: string): CookieOptions {
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: "lax",
    path,
    maxAge: maxAgeMs,
  };
}

export const ACCESS_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TTL_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
export const REFRESH_TTL_DEFAULT_MS = 12 * 60 * 60 * 1000;

export function setAccessCookie(res: Response, token: string): void {
  res.cookie(ACCESS_COOKIE, token, baseOptions(ACCESS_TTL_MS, ACCESS_PATH));
}

export function setRefreshCookie(
  res: Response,
  token: string,
  remember: boolean,
): void {
  const ttl = remember ? REFRESH_TTL_REMEMBER_MS : REFRESH_TTL_DEFAULT_MS;
  res.cookie(REFRESH_COOKIE, token, baseOptions(ttl, REFRESH_PATH));
}

export function clearAuthCookies(res: Response): void {
  // 清除时 path 必须与设置时一致才会真正生效
  res.clearCookie(ACCESS_COOKIE, { path: ACCESS_PATH });
  res.clearCookie(REFRESH_COOKIE, { path: REFRESH_PATH });
}
