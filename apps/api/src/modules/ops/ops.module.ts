import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { BillingModule } from "../billing/billing.module";
import { MailModule } from "../mail/mail.module";
import { OpsController } from "./ops.controller";
import { SitePublicController } from "./site-public.controller";
import { OpsService } from "./ops.service";

@Module({
  imports: [AuthModule, MailModule, BillingModule],
  controllers: [OpsController, SitePublicController],
  providers: [OpsService],
  exports: [OpsService],
})
export class OpsModule {}
