import { Module } from "@nestjs/common";
import { AccountsModule } from "../accounts/accounts.module.js";
import { CallbacksModule } from "../callbacks/callbacks.module.js";
import { MediaEdgeGuard } from "../../common/guards/media-edge.guard.js";
import { ApplicationsModule } from "../applications/applications.module.js";
import { MediaGrantsModule } from "../media-grants/media-grants.module.js";
import { RecordingsModule } from "../recordings/recordings.module.js";
import { CallCallbacksService } from "./call-callbacks.service.js";
import { CallEventsService } from "./call-events.service.js";
import { CallLifecycleService } from "./call-lifecycle.service.js";
import { CallMediaFactory } from "./call-media.js";
import { CallOriginationService } from "./call-origination.service.js";
import { CallSessions } from "./call-sessions.js";
import { CallSweeperService } from "./call-sweeper.service.js";
import { CallsController } from "./calls.controller.js";
import { CallsService } from "./calls.service.js";
import { InternalCallsController } from "./internal-calls.controller.js";
import { AnswerUrlService } from "./answer-url.service.js";

@Module({
  imports: [
    AccountsModule,
    ApplicationsModule,
    MediaGrantsModule,
    CallbacksModule,
    RecordingsModule,
  ],
  controllers: [CallsController, InternalCallsController],
  providers: [
    CallsService,
    CallSessions,
    CallLifecycleService,
    CallMediaFactory,
    CallCallbacksService,
    CallOriginationService,
    CallSweeperService,
    CallEventsService,
    AnswerUrlService,
    MediaEdgeGuard,
  ],
})
export class CallsModule {}
