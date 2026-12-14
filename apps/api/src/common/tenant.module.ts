import { Module } from "@nestjs/common";

/**
 * 占位模块：未来可在这里注册全局 interceptor / pipe / Prisma 中间件。
 * M0 暂时只导出空模块，保证 AppModule 引用稳定。
 */
@Module({})
export class TenantInterceptorModule {}
