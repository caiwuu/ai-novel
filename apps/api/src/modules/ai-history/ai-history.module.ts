import { Module } from "@nestjs/common";
import { AiHistoryController } from "./ai-history.controller";
import { AiHistoryService } from "./ai-history.service";

@Module({
  controllers: [AiHistoryController],
  providers: [AiHistoryService],
})
export class AiHistoryModule {}
