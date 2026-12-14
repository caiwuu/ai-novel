import { Module } from "@nestjs/common";
import { DashboardController } from "./dashboard.controller";
import { WorksModule } from "../works/works.module";

@Module({
  imports: [WorksModule],
  controllers: [DashboardController],
})
export class DashboardModule {}
