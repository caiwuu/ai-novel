import path from "node:path";
import type { NextConfig } from "next";
import pkg from "./package.json";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  // Docker 部署：standalone 输出（自带最小 node_modules 的 server.js）
  // monorepo 下 tracing root 必须指到仓库根，否则 workspace 依赖收不进去
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, ".."),
  env: {
    // 编译期注入；用于 Help 菜单 / 关于 弹窗显示
    NEXT_PUBLIC_APP_VERSION: pkg.version,
  },
};

export default nextConfig;
