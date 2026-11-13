import { Global, Module } from "@nestjs/common";
import { AriClient } from "./ari.client.js";
import { AriEventsService } from "./ari-events.service.js";

@Global()
@Module({
  providers: [AriClient, AriEventsService],
  exports: [AriClient, AriEventsService],
})
export class AriModule {}
