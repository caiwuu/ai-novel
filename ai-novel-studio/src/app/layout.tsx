import { ShortcutSettingsLoader } from "@/components/ShortcutSettingsLoader";
import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/lib/auth-context";
import { ThemeProvider } from "@/lib/theme-context";

export const metadata: Metadata = {
  title: "AI小说工坊",
  description: "AI 驱动的小说创作平台",
};

/**
 * inline script:在 React hydrate 之前就把 localStorage 里的主题
 * 写到 <html data-theme>,避免页面刷新时一闪 light 再切 dark。
 * 必须放在 <head>(或 body 顶部),且必须是同步脚本。
 */
const themeBootstrap = `
(function() {
  try {
    var t = localStorage.getItem('ai-novel:theme');
    if (t === 'dark') document.documentElement.dataset.theme = 'dark';
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="h-full" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body className="min-h-full">
        <ThemeProvider>
          <AuthProvider>
            <ShortcutSettingsLoader />
            <div className="app-root h-screen flex flex-col bg-bg overflow-hidden">
              {children}
            </div>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
