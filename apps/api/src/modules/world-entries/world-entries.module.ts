import { Module } from "@nestjs/common";
import { WorldEntriesController } from "./world-entries.controller";
import { WorldEntriesService } from "./world-entries.service";

@Module({
  controllers: [WorldEntriesController],
  providers: [WorldEntriesService],
})
export class WorldEntriesModule {}
