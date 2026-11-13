import { Module } from "@nestjs/common";
import { ApplicationsModule } from "../applications/applications.module.js";
import { WebhooksModule } from "../webhooks/webhooks.module.js";
import { CallEventsService } from "./call-events.service.js";
import { CallLifecycleService } from "./call-lifecycle.service.js";
import { CallSessions } from "./call-sessions.js";
import { CallsController } from "./calls.controller.js";
import { CallsService } from "./calls.service.js";

@Module({
  imports: [ApplicationsModule, WebhooksModule],
  controllers: [CallsController],
  providers: [
    CallsService,
    CallSessions,
    CallLifecycleService,
    CallEventsService,
  ],
})
export class CallsModule {}
