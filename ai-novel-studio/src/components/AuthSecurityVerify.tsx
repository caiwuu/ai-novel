"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AuthChallengeProof, AuthChallengeResponse } from "@ai-novel/shared";
import { apiBase } from "@/lib/api";

interface Props {
  /** 每次提交失败后递增，触发重新签发新挑战并重置滑块 */
  resetKey: number;
  /** 验证通过时回传完整证明；重置或未通过时回传 null */
  onChange: (proof: AuthChallengeProof | null) => void;
}

const SLIDER_TOLERANCE = 6; // 与后端 SLIDER_TOLERANCE 对齐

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
    // 让出主线程，保证滑块拖动丝滑不掉帧
    await new Promise((r) => setTimeout(r, 0));
  }
  return null;
}

export function AuthSecurityVerify({ resetKey, onChange }: Props) {
  const [phase, setPhase] = useState<
    "loading" | "disabled" | "ready" | "computing" | "verified" | "error"
  >("loading");
  const [challenge, setChallenge] = useState<string>("");
  const [targetPercent, setTargetPercent] = useState<number>(72);
  const [hint, setHint] = useState<string>("");

  // 滑块位置 0..100
  const [percent, setPercent] = useState<number>(0);
  const [dragging, setDragging] = useState<boolean>(false);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragStartMsRef = useRef<number>(0);
  const movesRef = useRef<number>(0);
  const powSolutionRef = useRef<string | null>(null);
  const sliderResultRef = useRef<{
    percent: number;
    durationMs: number;
    moves: number;
  } | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const tryFinalize = useCallback(
    (ch: string) => {
      const sol = powSolutionRef.current;
      const sl = sliderResultRef.current;
      if (sol && sl) {
        setPhase("verified");
        setHint("");
        onChangeRef.current({
          challenge: ch,
          powSolution: sol,
          sliderPercent: sl.percent,
          sliderDurationMs: sl.durationMs,
          sliderMoves: sl.moves,
        });
      }
    },
    [],
  );

  const loadChallenge = useCallback(async (signal: { aborted: boolean }) => {
    setPhase("loading");
    setPercent(0);
    setHint("");
    powSolutionRef.current = null;
    sliderResultRef.current = null;
    onChangeRef.current(null);

    try {
      const res = await fetch(`${apiBase()}/auth/challenge`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as AuthChallengeResponse;
      if (signal.aborted) return;

      if (!data.active || !data.challenge) {
        setPhase("disabled");
        onChangeRef.current({});
        return;
      }

      const ch = data.challenge;
      const diff = data.difficulty ?? 18;
      const target = data.targetPercent ?? 72;
      setChallenge(ch);
      setTargetPercent(target);
      setPhase("ready");

      // 后台静默开始计算 PoW，用户填完账号密码拖动滑块时基本已算好
      void solvePow(ch, diff, signal).then((solution) => {
        if (signal.aborted || !solution) return;
        powSolutionRef.current = solution;
        tryFinalize(ch);
      });
    } catch {
      if (signal.aborted) return;
      setPhase("error");
      setHint("安全验证加载失败，点击刷新重试");
    }
  }, [tryFinalize]);

  useEffect(() => {
    const signal = { aborted: false };
    void loadChallenge(signal);
    return () => {
      signal.aborted = true;
    };
  }, [resetKey, loadChallenge]);

  const computePercentFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const handleWidth = 40;
    const usable = Math.max(1, rect.width - handleWidth);
    const raw = ((clientX - rect.left - handleWidth / 2) / usable) * 100;
    return Math.max(0, Math.min(100, Math.round(raw)));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (phase !== "ready") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    setHint("");
    dragStartMsRef.current = performance.now();
    movesRef.current = 0;
    setPercent(computePercentFromClientX(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || phase !== "ready") return;
    movesRef.current += 1;
    setPercent(computePercentFromClientX(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || phase !== "ready") return;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const finalPercent = computePercentFromClientX(e.clientX);
    const durationMs = Math.round(performance.now() - dragStartMsRef.current);
    const moves = movesRef.current;

    if (Math.abs(finalPercent - targetPercent) > SLIDER_TOLERANCE) {
      setPercent(0);
      setHint("请将滑块拖至虚线目标框内");
      return;
    }
    if (durationMs < 150 || moves < 4) {
      setPercent(0);
      setHint("拖动过快，请平稳拖动至目标框内");
      return;
    }

    // 锁定到目标位
    setPercent(targetPercent);
    sliderResultRef.current = {
      percent: finalPercent,
      durationMs,
      moves,
    };

    if (powSolutionRef.current) {
      tryFinalize(challenge);
    } else {
      setPhase("computing");
    }
  };

  if (phase === "disabled") return null;

  const isVerified = phase === "verified";
  const isComputing = phase === "computing";

  return (
    <div className="space-y-1.5 select-none">
      <div className="flex items-center justify-between text-[11.5px]">
        <span className="text-text-soft font-medium">
          安全验证
          <span className="text-text-mute font-normal ml-1.5">
            {isVerified
              ? "已通过人机与工作量校验"
              : isComputing
                ? "正在完成算力校验…"
                : "拖动滑块对齐右侧虚线框"}
          </span>
        </span>
        {(phase === "ready" || phase === "error") && (
          <button
            type="button"
            onClick={() => void loadChallenge({ aborted: false })}
            className="text-text-mute hover:text-brand text-[11px]"
          >
            换一个
          </button>
        )}
      </div>

      {/* 滑块轨道 */}
      <div
        ref={trackRef}
        className={`relative h-10 rounded-lg border overflow-hidden transition-colors ${
          isVerified
            ? "bg-success/10 border-success/40"
            : phase === "error"
              ? "bg-danger/5 border-danger/30"
              : "bg-bg border-border"
        }`}
      >
        {/* 已滑过的进度条 */}
        <div
          className={`absolute inset-y-0 left-0 transition-[background-color] ${
            isVerified ? "bg-success/15" : "bg-brand/15"
          }`}
          style={{
            width: `calc(${percent}% * (100% - 40px) / 100% + 20px)`,
            transition: dragging ? "none" : "width 180ms ease-out",
          }}
        />

        {/* 目标虚线卡槽（指示对齐位置） */}
        {phase !== "loading" && phase !== "error" && (
          <div
            className={`absolute top-1 bottom-1 w-10 rounded-md border-2 border-dashed pointer-events-none transition-colors ${
              isVerified
                ? "border-success/60 bg-success/10"
                : "border-brand/55 bg-brand/5"
            }`}
            style={{
              left: `calc(${targetPercent}% * (100% - 40px) / 100%)`,
            }}
          />
        )}

        {/* 轨道居中提示文案 */}
        <div className="absolute inset-0 grid place-items-center pointer-events-none text-[12px]">
          {phase === "loading" ? (
            <span className="text-text-mute">正在初始化安全校验…</span>
          ) : phase === "error" ? (
            <span className="text-danger">{hint}</span>
          ) : isVerified ? (
            <span className="text-success font-medium">✓ 验证通过</span>
          ) : isComputing ? (
            <span className="text-brand font-medium">正在完成工作量校验…</span>
          ) : (
            <span className="text-text-mute">
              {dragging ? "对齐虚线框后松开" : "按住滑块向右拖动"}
            </span>
          )}
        </div>

        {/* 可拖动滑块手柄 */}
        {phase !== "loading" && phase !== "error" && (
          <div
            role="slider"
            aria-label="安全验证滑块"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            tabIndex={phase === "ready" ? 0 : -1}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={`absolute top-0.5 bottom-0.5 w-10 rounded-md flex items-center justify-center shadow-xs touch-none ${
              isVerified
                ? "bg-success text-white cursor-default"
                : isComputing
                  ? "bg-brand text-white cursor-wait"
                  : dragging
                    ? "bg-brand text-white cursor-grabbing shadow-md"
                    : "bg-panel border border-border text-text-soft hover:border-brand hover:text-brand cursor-grab"
            }`}
            style={{
              left: `calc(${percent}% * (100% - 40px) / 100%)`,
              transition: dragging ? "none" : "left 180ms ease-out",
            }}
          >
            {isVerified ? (
              <span className="text-[14px] font-bold">✓</span>
            ) : isComputing ? (
              <span className="w-3.5 h-3.5 rounded-full border-2 border-white/40 border-t-white animate-spin" />
            ) : (
              <span className="text-[13px] tracking-tighter font-semibold">»</span>
            )}
          </div>
        )}
      </div>

      {hint && phase === "ready" && (
        <div className="text-[11.5px] text-warn">{hint}</div>
      )}
    </div>
  );
}
