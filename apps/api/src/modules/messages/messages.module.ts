import { Module } from "@nestjs/common";
import { AccountsModule } from "../accounts/accounts.module.js";
import { CallbacksModule } from "../callbacks/callbacks.module.js";
import { ApplicationsModule } from "../applications/applications.module.js";
import { GatewaysModule } from "../gateways/gateways.module.js";
import { MessageEventsService } from "./message-events.service.js";
import { MessageSweeperService } from "./message-sweeper.service.js";
import { MessagesController } from "./messages.controller.js";
import { MessagesService } from "./messages.service.js";

@Module({
  imports: [
    AccountsModule,
    ApplicationsModule,
    CallbacksModule,
    GatewaysModule,
  ],
  controllers: [MessagesController],
  providers: [MessagesService, MessageEventsService, MessageSweeperService],
})
export class MessagesModule {}
