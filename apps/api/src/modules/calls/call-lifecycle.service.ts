import { BeforeApplicationShutdown, Injectable, Logger } from "@nestjs/common";
import { and, eq, inArray } from "drizzle-orm";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  calls,
  type Call,
  type CallStatus,
  type Transaction,
} from "@gsm2sip-telephony/database";
import { AriClient } from "../ari/ari.client.js";
import {
  WebhooksService,
  type WebhookEvent,
} from "../webhooks/webhooks.service.js";
import {
  CallEnd,
  HangupSource,
  resolveEndStatus,
  TERMINAL,
} from "./call-status.js";
import { CallSession, CallSessions } from "./call-sessions.js";
import { MediaGrantsService } from "../media-grants/media-grants.service.js";
import { CallCallbacksService } from "./call-callbacks.service.js";
import { APP_LEG_TIMEOUT_S } from "./call-origination.service.js";

export const WATCHDOG_MS = (APP_LEG_TIMEOUT_S + 15) * 1000;

/** One terminal event per call: the outcome-specific one, or call.completed. */
const TERMINAL_EVENT: Partial<Record<CallStatus, WebhookEvent>> = {
  busy: "call.busy",
  "no-answer": "call.no-answer",
  failed: "call.failed",
  cancelled: "call.cancelled",
};

/** Shared call operations used by both the ARI event handler and the HTTP API. */
@Injectable()
export class CallLifecycleService implements BeforeApplicationShutdown {
  private readonly log = new Logger(CallLifecycleService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly ari: AriClient,
    private readonly sessions: CallSessions,
    private readonly webhooks: WebhooksService,
    private readonly grants: MediaGrantsService,
    private readonly callNotifications: CallCallbacksService,
  ) {}

  /**
   * SIGTERM: stop accepting new calls and close live ones cleanly. Without
   * this the in-memory sessions vanish and the next boot's sweep marks their
   * rows failed. `finalize()` hangs up both legs and writes the terminal state.
   */
  async beforeApplicationShutdown(signal?: string) {
    this.sessions.beginDrain();
    const live = this.sessions.list();
    if (!live.length) return;
    this.log.log(
      `draining ${live.length} live call(s) on ${signal ?? "shutdown"}`,
    );
    await Promise.all(
      live.map((s) => this.safeFinalize(s, { cause: 16, source: "api" })),
    );
  }

  armWatchdog(s: CallSession, ms: number, source: HangupSource = "timeout") {
    this.clearWatchdog(s);
    s.watchdog = setTimeout(
      () => void this.safeFinalize(s, { cause: 19, source }),
      ms,
    );
  }

  clearWatchdog(s: CallSession) {
    if (s.watchdog) clearTimeout(s.watchdog);
    s.watchdog = undefined;
  }

  /** Queue the stored row's webhook in the caller's transaction. */
  async enqueueRecorded(
    tx: Transaction,
    s: CallSession,
    event: WebhookEvent,
    call: Call,
  ) {
    await this.webhooks.enqueue(
      tx,
      s.application.webhookUrl,
      event,
      call,
      s.callUuid,
    );
    return call;
  }

  /** Alerting: emitted once per call even though ARI can repeat ChannelStateChange. */
  async markRinging(s: CallSession) {
    if (s.ringingNotified || s.ended) return;
    // Conditional: a late Ringing event must never move an answered call back.
    const call = await this.db.transaction(async (tx) => {
      const [call] = await tx
        .update(calls)
        .set({ status: "ringing" })
        .where(
          and(
            eq(calls.uuid, s.callUuid),
            inArray(calls.status, ["queued", "ringing"] as CallStatus[]),
          ),
        )
        .returning();
      if (!call) return null;
      return this.enqueueRecorded(tx, s, "call.ringing", call);
    });
    // Set after the write so a DB failure can be retried; a no-op update
    // (already answered/terminal) must not be retried.
    s.ringingNotified = true;
    if (!call) return;
    this.webhooks.notify();
    this.callNotifications.ring(s, call);
  }

  async markAnswered(s: CallSession) {
    if (s.answered || s.ended) return;
    // Set before the write on purpose: if the DB write fails, the session still
    // knows the call was answered, so finalize() records it as completed rather
    // than failed. answeredAt may stay null in that rare case.
    s.answered = true;
    this.clearWatchdog(s);
    // Conditional: finalize() may have written a terminal state concurrently.
    const call = await this.db.transaction(async (tx) => {
      const [call] = await tx
        .update(calls)
        .set({ status: "in-progress", answeredAt: new Date() })
        .where(
          and(
            eq(calls.uuid, s.callUuid),
            inArray(calls.status, [
              "queued",
              "ringing",
              "in-progress",
            ] as CallStatus[]),
          ),
        )
        .returning();
      if (!call) return null;
      return this.enqueueRecorded(tx, s, "call.answered", call);
    });
    if (!call) return;
    this.webhooks.notify();
  }

  /** Fire-and-forget teardown for timers/event handlers: never rejects. */
  async safeFinalize(s: CallSession, end: CallEnd) {
    try {
      await this.finalize(s, end);
    } catch (e) {
      this.log.error(`finalize ${s.callUuid} failed: ${(e as Error).message}`);
    }
  }

  /** Idempotent teardown: hang up both legs, drop the bridge, close the record, fire call.completed. */
  async finalize(s: CallSession, end: CallEnd) {
    if (s.ended) return;
    s.ended = true;
    this.clearWatchdog(s);
    if (s.pendingTransfer?.timer) clearTimeout(s.pendingTransfer.timer);
    const pendingChannel = s.pendingTransfer?.channelId;
    s.pendingTransfer = undefined;
    this.sessions.remove(s);

    const q850 = end.cause ?? 16;
    const hangups = [
      this.ari.hangup(s.gsmChannelId, q850),
      this.ari.hangup(s.appChannelId, q850),
    ];
    if (pendingChannel) hangups.push(this.ari.hangup(pendingChannel, q850));
    // ARI may already be unreachable during shutdown; the record still has to
    // close, otherwise the next boot's sweep marks the call failed.
    await Promise.all(hangups).catch((e) =>
      this.log.warn(
        `call ${s.callUuid}: hangup failed: ${(e as Error).message}`,
      ),
    );
    if (s.bridgeId)
      await this.ari
        .destroyBridge(s.bridgeId)
        .catch((e) =>
          this.log.warn(
            `call ${s.callUuid}: bridge cleanup failed: ${(e as Error).message}`,
          ),
        );
    void this.grants.deleteForCall(s.callUuid);

    try {
      const call = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .update(calls)
          .set({
            status: resolveEndStatus({
              direction: s.direction,
              answered: s.answered,
              cause: end.cause,
              source: end.source,
            }),
            hangupCause: end.cause,
            hangupSource: end.source,
            endedAt: new Date(),
          })
          .where(eq(calls.uuid, s.callUuid))
          .returning();
        if (row) {
          const event = TERMINAL_EVENT[row.status] ?? "call.completed";
          await this.webhooks.enqueue(
            tx,
            s.application.webhookUrl,
            event,
            row,
            s.callUuid,
          );
        }
        return row;
      });
      if (call) {
        this.webhooks.notify();
        this.callNotifications.hangup(s, call);
      }
      this.log.log(
        `call ${s.callUuid} ${call?.status} (cause=${end.cause} by ${end.source})`,
      );
    } catch (e) {
      // The legs are already down; sweepOrphanedLiveCalls() will close the row.
      this.log.error(
        `call ${s.callUuid}: could not close record: ${(e as Error).message}`,
      );
    }
  }

  isTerminal(status: CallStatus) {
    return TERMINAL.includes(status);
  }
}
