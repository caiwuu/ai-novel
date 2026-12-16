import { Suspense } from "react";
import { TopBar } from "@/components/TopBar";
import { SiteAnnouncementBanner } from "@/components/SiteAnnouncementBanner";

/**
 * (work) 路由组全员依赖 useSearchParams（?work= 透传），
 * 生产构建的静态预渲染要求它们处于 Suspense 边界内 —— 在布局层包一次，
 * 子页面无需各自处理。fallback 留空：这些页面本就是纯 CSR，首帧由客户端渲染。
 */
export default function WorkLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={null}>
      <SiteAnnouncementBanner />
      <div className="topbar-host">
        <TopBar />
      </div>
      {children}
    </Suspense>
  );
}
