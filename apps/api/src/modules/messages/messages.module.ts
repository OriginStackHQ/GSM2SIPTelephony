import { Module } from "@nestjs/common";
import { CallbacksModule } from "../callbacks/callbacks.module.js";
import { ApplicationsModule } from "../applications/applications.module.js";
import { GatewaysModule } from "../gateways/gateways.module.js";
import { WebhooksModule } from "../webhooks/webhooks.module.js";
import { MessageEventsService } from "./message-events.service.js";
import { MessageSweeperService } from "./message-sweeper.service.js";
import { MessagesController } from "./messages.controller.js";
import { MessagesService } from "./messages.service.js";

@Module({
  imports: [
    ApplicationsModule,
    CallbacksModule,
    GatewaysModule,
    WebhooksModule,
  ],
  controllers: [MessagesController],
  providers: [MessagesService, MessageEventsService, MessageSweeperService],
})
export class MessagesModule {}
