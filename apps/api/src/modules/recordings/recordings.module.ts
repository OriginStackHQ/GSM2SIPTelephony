import { Module } from "@nestjs/common";
import { AccountsModule } from "../accounts/accounts.module.js";
import { CallbacksModule } from "../callbacks/callbacks.module.js";
import { RecordingEventsService } from "./recording-events.service.js";
import { RecordingSweeperService } from "./recording-sweeper.service.js";
import { RecordingsController } from "./recordings.controller.js";
import { RecordingsService } from "./recordings.service.js";

@Module({
  imports: [AccountsModule, CallbacksModule],
  controllers: [RecordingsController],
  providers: [
    RecordingsService,
    RecordingEventsService,
    RecordingSweeperService,
  ],
  exports: [RecordingsService],
})
export class RecordingsModule {}
