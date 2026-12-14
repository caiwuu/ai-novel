"use client";

import Link from "next/link";
import { useEffect } from "react";

/**
 * (work) 路由组的错误边界。
 * 没有它的话，写作页任何一次渲染期异常都会冒泡到 Next.js 默认错误页 —— 整屏白，
 * 连"回作品列表"都点不到。
 */
export default function WorkError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("(work) route error", error);
  }, [error]);

  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-[13px]">
      <div className="text-text font-medium">页面出错了</div>
      <div className="max-w-[460px] text-center text-[12.5px] text-text-mute leading-relaxed">
        这一步没能渲染出来。已保存的内容不受影响，可以先重试；如果反复出现，
        请回到作品列表重新进入。
      </div>
      <div className="mt-1 flex items-center gap-2">
        <button
          onClick={reset}
          className="px-3 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[12.5px] font-medium"
        >
          重试
        </button>
        <Link
          href="/works"
          className="px-3 h-9 inline-flex items-center rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft"
        >
          返回我的小说
        </Link>
      </div>
    </div>
  );
}
