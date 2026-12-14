import { Global, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { QuotaService } from "./quota.service";
import { QuotaController } from "./quota.controller";

/**
 * §10.5 配额模块。
 *
 * 标 @Global 让 AITaskService、enqueue-* 这些散落的入队点都能轻易注入 QuotaService，
 * 否则要去每个 module 的 imports 加这一项。
 */
@Global()
@Module({
  imports: [ConfigModule],
  controllers: [QuotaController],
  providers: [QuotaService],
  exports: [QuotaService],
})
export class QuotaModule {}
