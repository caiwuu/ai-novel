"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

const tabs = [
  { href: "/compose", label: "故事内核" },
  { href: "/characters", label: "人物" },
  { href: "/world", label: "世界观" },
  { href: "/outline", label: "大纲" },
  { href: "/impact", label: "改动影响" },
];

/** 标签栏右侧提示的挂载点；提示内容归各页面，标签栏本身归布局 */
const HintSlot = createContext<HTMLElement | null>(null);

export function SubNavProvider({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <HintSlot.Provider value={slot}>
      <div className="flex-1 flex flex-col min-h-0">
        <SubNav slotRef={setSlot} />
        {children}
      </div>
    </HintSlot.Provider>
  );
}

/** 页面里渲染它，内容会出现在标签栏右侧；页面卸载时自动消失 */
export function SubNavHint({ children }: { children: ReactNode }) {
  const slot = useContext(HintSlot);
  return slot ? createPortal(children, slot) : null;
}

function SubNav({ slotRef }: { slotRef: (el: HTMLElement | null) => void }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // (work) 子路由都需要带 ?work= 才能正确加载真实数据；缺失时不显示标签栏
  const workId = searchParams.get("work");
  // 没选作品时各页只显示"先选择一部作品"，标签栏没有可去的地方
  if (!workId) return null;
  const suffix = `?work=${workId}`;

  return (
    <nav className="mx-2 mt-2 bg-panel rounded-xl shadow-sm px-3 py-1.5 flex items-center gap-1">
      {tabs.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={`${t.href}${suffix}`}
            className={`px-3 py-1.5 text-[13px] rounded-md transition-colors ${
              active
                ? "bg-brand-soft text-brand font-medium"
                : "text-text-soft hover:text-text hover:bg-bg"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
      <span ref={slotRef} className="ml-auto text-[11.5px] text-text-mute pr-2" />
    </nav>
  );
}
