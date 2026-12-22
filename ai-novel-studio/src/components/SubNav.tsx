"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

const tabs = [
  { href: "/compose", label: "故事内核" },
  { href: "/characters", label: "人物" },
  { href: "/world", label: "世界观" },
  { href: "/outline", label: "大纲" },
  { href: "/impact", label: "改动影响" },
];

export function SubNav({ hint }: { hint?: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // (work) 子路由都需要带 ?work= 才能正确加载真实数据；缺失时不附加避免污染 URL
  const workId = searchParams.get("work");
  const suffix = workId ? `?work=${workId}` : "";

  return (
    <nav className="bg-panel rounded-xl shadow-sm px-3 py-1.5 flex items-center gap-1">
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
      {hint && (
        <span className="ml-auto text-[11.5px] text-text-mute pr-2">{hint}</span>
      )}
    </nav>
  );
}
