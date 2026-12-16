"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AuthChallengeProof, AuthChallengeResponse } from "@ai-novel/shared";
import { apiBase } from "@/lib/api";
import { useTheme } from "@/lib/theme-context";

interface Props {
  /** 每次提交失败后递增，触发重新签发挑战并重置 Turnstile */
  resetKey: number;
  /** 验证通过时回传完整证明；重置或未通过时回传 null */
  onChange: (proof: AuthChallengeProof | null) => void;
}

interface TurnstileAPI {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      language?: string;
      size?: "normal" | "compact" | "flexible";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileAPI;
  }
}

const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let turnstileLoadPromise: Promise<TurnstileAPI> | null = null;

function loadTurnstileScript(): Promise<TurnstileAPI> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("SSR"));
  }
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileLoadPromise) return turnstileLoadPromise;

  turnstileLoadPromise = new Promise<TurnstileAPI>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
    );
    if (existing) {
      const check = () => {
        if (window.turnstile) resolve(window.turnstile);
        else setTimeout(check, 50);
      };
      check();
      return;
    }

    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error("Turnstile SDK unavailable"));
    };
    script.onerror = () => {
      turnstileLoadPromise = null;
      reject(new Error("Failed to load Cloudflare Turnstile"));
    };
    document.head.appendChild(script);
  });

  return turnstileLoadPromise;
}

function leadingZeroBits(bytes: Uint8Array): number {
  let bits = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0) {
      bits += 8;
      continue;
    }
    let mask = 0x80;
    while ((b & mask) === 0 && mask > 0) {
      bits += 1;
      mask >>= 1;
    }
    break;
  }
  return bits;
}

async function solvePow(
  challenge: string,
  difficulty: number,
  signal: { aborted: boolean },
): Promise<string | null> {
  const encoder = new TextEncoder();
  let n = 0;
  const BATCH = 250;
  while (!signal.aborted) {
    for (let i = 0; i < BATCH; i++) {
      if (signal.aborted) return null;
      const candidate = n.toString(36);
      const data = encoder.encode(`${challenge}:${candidate}`);
      const buf = await crypto.subtle.digest("SHA-256", data);
      if (leadingZeroBits(new Uint8Array(buf)) >= difficulty) {
        return candidate;
      }
      n += 1;
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  return null;
}

export function AuthSecurityVerify({ resetKey, onChange }: Props) {
  const { theme } = useTheme();
  const [loading, setLoading] = useState(true);
  const [disabled, setDisabled] = useState(false);
  const [powActive, setPowActive] = useState(false);
  const [powReady, setPowReady] = useState(false);
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [turnstileReady, setTurnstileReady] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const widgetBoxRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  const challengeRef = useRef<string>("");
  const powSolutionRef = useRef<string | null>(null);
  const turnstileTokenRef = useRef<string | null>(null);
  const needPowRef = useRef<boolean>(false);
  const needTurnstileRef = useRef<boolean>(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const emitIfReady = useCallback(() => {
    const powOk = !needPowRef.current || Boolean(powSolutionRef.current);
    const tsOk = !needTurnstileRef.current || Boolean(turnstileTokenRef.current);
    if (powOk && tsOk) {
      onChangeRef.current({
        ...(needPowRef.current
          ? {
              challenge: challengeRef.current,
              powSolution: powSolutionRef.current ?? undefined,
            }
          : {}),
        ...(needTurnstileRef.current
          ? { turnstileToken: turnstileTokenRef.current ?? undefined }
          : {}),
      });
    } else {
      onChangeRef.current(null);
    }
  }, []);

  const reloadAll = useCallback(
    async (signal: { aborted: boolean }) => {
      setLoading(true);
      setErrMsg(null);
      setPowReady(false);
      setTurnstileReady(false);
      powSolutionRef.current = null;
      turnstileTokenRef.current = null;
      onChangeRef.current(null);

      try {
        const res = await fetch(`${apiBase()}/auth/challenge`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as AuthChallengeResponse;
        if (signal.aborted) return;

        const hasPow = Boolean(data.active && data.challenge);
        const hasTurnstile = Boolean(data.turnstileSiteKey);

        needPowRef.current = hasPow;
        needTurnstileRef.current = hasTurnstile;
        setPowActive(hasPow);
        setSiteKey(data.turnstileSiteKey ?? null);

        if (!hasPow && !hasTurnstile) {
          setDisabled(true);
          setLoading(false);
          onChangeRef.current({});
          return;
        }

        setDisabled(false);
        setLoading(false);

        if (hasPow && data.challenge) {
          challengeRef.current = data.challenge;
          void solvePow(data.challenge, data.difficulty ?? 18, signal).then(
            (sol) => {
              if (signal.aborted || !sol) return;
              powSolutionRef.current = sol;
              setPowReady(true);
              emitIfReady();
            },
          );
        }
      } catch {
        if (signal.aborted) return;
        setLoading(false);
        setErrMsg("安全验证初始化失败，请点击重试");
      }
    },
    [emitIfReady],
  );

  // 拉取挑战 & 求解 PoW
  useEffect(() => {
    const signal = { aborted: false };
    void reloadAll(signal);
    return () => {
      signal.aborted = true;
    };
  }, [resetKey, reloadAll]);

  // 渲染 Cloudflare Turnstile 官方组件
  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;

    void loadTurnstileScript()
      .then((api) => {
        if (cancelled || !widgetBoxRef.current) return;
        if (widgetIdRef.current) {
          try {
            api.remove(widgetIdRef.current);
          } catch {
            // ignore
          }
          widgetIdRef.current = null;
        }
        widgetBoxRef.current.innerHTML = "";
        widgetIdRef.current = api.render(widgetBoxRef.current, {
          sitekey: siteKey,
          theme: theme === "dark" ? "dark" : "light",
          language: "zh-CN",
          size: "flexible",
          callback: (token) => {
            if (cancelled) return;
            turnstileTokenRef.current = token;
            setTurnstileReady(true);
            setErrMsg(null);
            emitIfReady();
          },
          "expired-callback": () => {
            if (cancelled) return;
            turnstileTokenRef.current = null;
            setTurnstileReady(false);
            emitIfReady();
          },
          "error-callback": () => {
            if (cancelled) return;
            turnstileTokenRef.current = null;
            setTurnstileReady(false);
            setErrMsg("安全验证加载异常，请点击重试");
            emitIfReady();
          },
        });
      })
      .catch(() => {
        if (cancelled) return;
        setErrMsg("安全验证组件加载失败，请检查网络后重试");
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, theme, resetKey, emitIfReady]);

  if (disabled) return null;

  const allPassed = (!powActive || powReady) && (!siteKey || turnstileReady);

  return (
    <div className="min-h-[65px] flex flex-col justify-center">
      {/* Cloudflare Turnstile 官方容器：始终占位 65px 防止加载瞬间把下方按钮顶跳 */}
      {siteKey ? (
        <div className="space-y-1.5">
          <div
            ref={widgetBoxRef}
            className="min-h-[65px] w-full flex items-center justify-center"
          />
          {errMsg && (
            <div className="flex items-center justify-between px-3 py-1.5 rounded-lg border bg-danger/5 border-danger/30 text-danger text-[12px]">
              <span>{errMsg}</span>
              <button
                type="button"
                onClick={() => void reloadAll({ aborted: false })}
                className="text-[11.5px] text-brand hover:underline shrink-0 ml-2"
              >
                重试
              </button>
            </div>
          )}
        </div>
      ) : (
        <div
          className={`flex items-center justify-between px-3 py-2.5 rounded-lg border text-[12px] transition-colors ${
            errMsg
              ? "bg-danger/5 border-danger/30 text-danger"
              : allPassed
                ? "bg-success/10 border-success/30 text-success"
                : "bg-bg border-border text-text-mute"
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {errMsg ? (
              <span>{errMsg}</span>
            ) : loading ? (
              <>
                <span className="w-3.5 h-3.5 rounded-full border-2 border-border border-t-brand animate-spin shrink-0" />
                <span>正在进行安全环境检测…</span>
              </>
            ) : allPassed ? (
              <>
                <span className="font-bold">✓</span>
                <span className="font-medium">安全环境校验已通过</span>
              </>
            ) : (
              <>
                <span className="w-3.5 h-3.5 rounded-full border-2 border-border border-t-brand animate-spin shrink-0" />
                <span>正在进行安全环境检测…</span>
              </>
            )}
          </div>

          {errMsg && (
            <button
              type="button"
              onClick={() => void reloadAll({ aborted: false })}
              className="text-[11.5px] text-brand hover:underline shrink-0 ml-2"
            >
              重试
            </button>
          )}
        </div>
      )}
    </div>
  );
}
