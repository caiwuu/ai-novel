import { Module } from "@nestjs/common";
import { CrossWorldController } from "./cross-world.controller";
import { CrossWorldService } from "./cross-world.service";

@Module({
  controllers: [CrossWorldController],
  providers: [CrossWorldService],
})
export class CrossWorldModule {}
