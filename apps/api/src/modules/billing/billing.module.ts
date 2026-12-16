import { Module } from "@nestjs/common";
import { QuotaModule } from "../quota/quota.module";
import { AlipayService } from "./alipay.service";
import { BillingService } from "./billing.service";
import { BillingController } from "./billing.controller";

@Module({
  imports: [QuotaModule],
  controllers: [BillingController],
  providers: [AlipayService, BillingService],
  exports: [AlipayService, BillingService],
})
export class BillingModule {}
