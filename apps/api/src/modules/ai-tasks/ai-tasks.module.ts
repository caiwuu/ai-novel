import { Module } from "@nestjs/common";
import { AiTasksController } from "./sse.controller";
import { EditorTasksController } from "./editor-tasks.controller";
import { ContextBuilderService } from "./context-builder.service";

@Module({
  controllers: [AiTasksController, EditorTasksController],
  providers: [ContextBuilderService],
  exports: [ContextBuilderService],
})
export class AiTasksModule {}
