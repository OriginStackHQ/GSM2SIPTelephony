import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { and, eq, isNull, lt, notInArray, or } from "drizzle-orm";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  calls,
  recordings,
  type CallStatus,
} from "@gsm2sip-telephony/database";
import { RecordingsService } from "./recordings.service.js";

const LIVE: CallStatus[] = ["queued", "ringing", "in-progress"];

/**
 * Recovers recordings whose completion event was lost (API restart, ARI
 * reconnect). Only rows of calls that are no longer live are touched: while a
 * call is live Asterisk may still be writing the file.
 */
@Injectable()
export class RecordingSweeperService implements OnApplicationBootstrap {
  private readonly log = new Logger(RecordingSweeperService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly recordings: RecordingsService,
  ) {}

  onApplicationBootstrap() {
    // Give CallSweeperService time to close calls orphaned by the restart first.
    setTimeout(() => void this.sweep(), 30_000).unref();
  }

  @Cron("*/10 * * * *", { waitForCompletion: true })
  async sweep(): Promise<void> {
    const rows = await this.db
      .select({ recording: recordings })
      .from(recordings)
      // Left join: a recording outlives its call, so the CDR row may be gone.
      .leftJoin(calls, eq(recordings.callUuid, calls.uuid))
      .where(
        and(
          eq(recordings.status, "recording"),
          or(isNull(calls.status), notInArray(calls.status, LIVE)),
          lt(recordings.createdAt, new Date(Date.now() - 60_000)),
        ),
      )
      .limit(100);
    if (!rows.length) return;
    for (const { recording } of rows) await this.recordings.complete(recording);
    this.log.log(`recovered ${rows.length} unfinished recording(s)`);
  }
}
