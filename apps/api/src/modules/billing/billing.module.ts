import { Module } from "@nestjs/common";
import { AlipayService } from "./alipay.service";
import { BillingService } from "./billing.service";
import { BillingController } from "./billing.controller";

@Module({
  controllers: [BillingController],
  providers: [AlipayService, BillingService],
  exports: [AlipayService, BillingService],
})
export class BillingModule {}
