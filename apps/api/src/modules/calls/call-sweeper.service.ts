import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { and, inArray, lt } from "drizzle-orm";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { calls, type CallStatus } from "@gsm2sip-telephony/database";
import { AriClient } from "../ari/ari.client.js";
import { CallSessions } from "./call-sessions.js";

const LIVE: CallStatus[] = ["queued", "ringing", "in-progress"];

/** Closes calls left non-terminal by a restart or by a lost in-memory session. */
@Injectable()
export class CallSweeperService implements OnApplicationBootstrap {
  private readonly log = new Logger(CallSweeperService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly ari: AriClient,
    private readonly sessions: CallSessions,
  ) {}

  /** Live-call state is in memory only; calls left non-terminal by a restart can't be controlled any more. */
  async onApplicationBootstrap() {
    const orphaned = await this.db
      .select({ uuid: calls.uuid })
      .from(calls)
      .where(inArray(calls.status, LIVE));
    if (!orphaned.length) return;
    this.log.warn(
      `marked ${orphaned.length} orphaned call(s) as failed after restart`,
    );
    await this.failOrphaned(orphaned.map(({ uuid }) => uuid));
  }

  /**
   * Safety net for a live row whose session is gone: `finalize()` could not
   * write the terminal state (DB hiccup) or a restart raced the boot sweep.
   * Without this the row keeps blocking its number until the next restart.
   */
  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async sweepOrphanedLiveCalls() {
    const cutoff = new Date(Date.now() - 2 * 60_000);
    const rows = await this.db
      .select({ uuid: calls.uuid })
      .from(calls)
      .where(and(inArray(calls.status, LIVE), lt(calls.startedAt, cutoff)));
    const orphaned = rows.filter((r) => !this.sessions.get(r.uuid));
    if (!orphaned.length) return;
    await this.failOrphaned(orphaned.map(({ uuid }) => uuid));
    this.log.warn(`swept ${orphaned.length} live call(s) with no session`);
  }

  private async failOrphaned(uuids: string[]) {
    if (!uuids.length) return;
    await this.db
      .update(calls)
      .set({ status: "failed", hangupSource: "control", endedAt: new Date() })
      .where(inArray(calls.uuid, uuids));
    // Asterisk may still hold the legs. The app leg and outbound GSM leg ids
    // are deterministic; inbound GSM ids are not recoverable, so that hangup
    // is a harmless 404. AriClient.hangup ignores 404s.
    await Promise.all(
      uuids.flatMap((uuid) => [
        this.ari.hangup(`gsm-${uuid}`, 16),
        this.ari.hangup(`app-${uuid}`, 16),
      ]),
    );
  }
}
