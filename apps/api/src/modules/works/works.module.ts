import { Module } from "@nestjs/common";
import { WorksController } from "./works.controller";
import { WorksTrashController } from "./trash.controller";
import { WorksService } from "./works.service";

@Module({
  controllers: [WorksController, WorksTrashController],
  providers: [WorksService],
  exports: [WorksService],
})
export class WorksModule {}
