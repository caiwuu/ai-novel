import { Module } from "@nestjs/common";
import { CrossCharacterController } from "./cross-character.controller";
import { CrossCharacterService } from "./cross-character.service";

@Module({
  controllers: [CrossCharacterController],
  providers: [CrossCharacterService],
})
export class CrossCharacterModule {}
