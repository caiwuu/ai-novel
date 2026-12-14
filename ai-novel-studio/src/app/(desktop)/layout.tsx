import { Suspense } from "react";
import { DesktopShell } from "@/components/DesktopShell";

export default function DesktopLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <DesktopShell>
      {/* 子页面用 useSearchParams（/works 的筛选进 URL）时，
          没有 Suspense 边界会让 next build 的静态预渲染直接失败 */}
      <Suspense fallback={null}>{children}</Suspense>
    </DesktopShell>
  );
}
