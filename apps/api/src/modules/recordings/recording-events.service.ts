import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import type {
  RecordingFailedEvent,
  RecordingFinishedEvent,
} from "../ari/ari.types.js";
import { RecordingsService } from "./recordings.service.js";

/** Bridges Asterisk recording events to the recordings service. */
@Injectable()
export class RecordingEventsService {
  private readonly log = new Logger(RecordingEventsService.name);

  constructor(private readonly recordings: RecordingsService) {}

  @OnEvent("ari.RecordingFinished")
  onFinished(ev: RecordingFinishedEvent) {
    const { name, duration } = ev.recording ?? {};
    if (!name) return;
    void this.recordings
      .onFinished(name, duration)
      .catch((e) =>
        this.log.error(
          `RecordingFinished ${name} failed: ${(e as Error).message}`,
        ),
      );
  }

  @OnEvent("ari.RecordingFailed")
  onFailed(ev: RecordingFailedEvent) {
    const name = ev.recording?.name;
    if (!name) return;
    void this.recordings
      .onFailed(name)
      .catch((e) =>
        this.log.error(
          `RecordingFailed ${name} failed: ${(e as Error).message}`,
        ),
      );
  }
}
