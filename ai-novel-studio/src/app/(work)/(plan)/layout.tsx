import { SubNavProvider } from "@/components/SubNav";

/**
 * 构思 / 分析各页共用的标签栏放在布局层：切换标签时它不卸载，
 * 页面显示"正在加载…"时也还在。各页用 <SubNavHint> 填右侧提示。
 */
export default function PlanLayout({ children }: { children: React.ReactNode }) {
  return <SubNavProvider>{children}</SubNavProvider>;
}
