import { Module } from "@nestjs/common";
import { ChaptersController } from "./chapters.controller";
import { ChaptersService } from "./chapters.service";
import { RevisionsService } from "./revisions.service";
import { ScenesService } from "./scenes.service";
import { UsageModule } from "../usage/usage.module";

@Module({
  imports: [UsageModule],
  controllers: [ChaptersController],
  providers: [ChaptersService, RevisionsService, ScenesService],
  exports: [ChaptersService, RevisionsService, ScenesService],
})
export class ChaptersModule {}
