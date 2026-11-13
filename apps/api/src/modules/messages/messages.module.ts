import { Module } from "@nestjs/common";
import { ApplicationsModule } from "../applications/applications.module.js";
import { GatewaysModule } from "../gateways/gateways.module.js";
import { WebhooksModule } from "../webhooks/webhooks.module.js";
import { MessagesController } from "./messages.controller.js";
import { MessagesService } from "./messages.service.js";

@Module({
  imports: [ApplicationsModule, GatewaysModule, WebhooksModule],
  controllers: [MessagesController],
  providers: [MessagesService],
})
export class MessagesModule {}
