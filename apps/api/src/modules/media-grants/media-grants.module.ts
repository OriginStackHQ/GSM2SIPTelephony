import { Module } from "@nestjs/common";
import { MediaEdgeGuard } from "../../common/guards/media-edge.guard.js";
import { InternalMediaGrantsController } from "./internal-media-grants.controller.js";
import { MediaGrantsService } from "./media-grants.service.js";

@Module({
  controllers: [InternalMediaGrantsController],
  providers: [MediaGrantsService, MediaEdgeGuard],
  exports: [MediaGrantsService],
})
export class MediaGrantsModule {}
