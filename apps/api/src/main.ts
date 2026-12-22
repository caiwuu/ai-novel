import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import { json, urlencoded } from "express";
import { AppModule } from "./app.module";
import { GlobalErrorFilter } from "./common/error.filter";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: ["log", "warn", "error", "debug"],
    // body 大小自己控制（Express 默认 100kb，长章节 ProseMirror JSON 会超）
    bodyParser: false,
  });

  app.setGlobalPrefix("api/v1");
  // 10mb：单章 5 万字的 ProseMirror JSON 约 1-2MB，留足余量；超限由
  // GlobalErrorFilter 映射为 413 PAYLOAD_TOO_LARGE
  // 备份导入是整个账号的数据，单独放宽到 200mb；必须挂在全局 parser 之前，
  // 否则全局 10mb 的 parser 先读完 body 并报 413
  app.use("/api/v1/backup/import", json({ limit: "200mb" }));
  // 导入旧稿：百万字 TXT 约 3-4mb，切成段落的 JSON 再大一些
  app.use("/api/v1/works/import-manuscript", json({ limit: "40mb" }));
  app.use(json({ limit: "10mb" }));
  app.use(urlencoded({ extended: true, limit: "10mb" }));
  // M6.1: cookie-parser 必须在 TenantGuard 之前（Guard 要从 cookie 读 access_token）
  app.use(cookieParser());
  app.useGlobalFilters(new GlobalErrorFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.enableCors({
    origin: ["http://localhost:3000", "http://127.0.0.1:3000"],
    credentials: true,
  });

  // M6.1：saas 模式下必须显式设置 APP_SECRET（fallback 仅供单机开发）
  const mode = process.env.APP_MODE ?? "single";
  if (mode === "saas" && !process.env.APP_SECRET) {
    throw new Error(
      "APP_MODE=saas requires APP_SECRET to be explicitly set (use: openssl rand -hex 32)",
    );
  }

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);

  const logger = new Logger("Bootstrap");
  logger.log(`AI Novel API listening on http://localhost:${port}/api/v1`);
  logger.log(`APP_MODE = ${mode}`);
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("Bootstrap failed:", err);
  process.exit(1);
});
