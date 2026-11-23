import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { eq, inArray } from "drizzle-orm";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { calls, type CallStatus } from "@gsm2sip-telephony/database";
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
import { buildAppDial } from "./dial-string.js";

export const APP_LEG_TIMEOUT_S = 30;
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
export class CallLifecycleService implements OnApplicationBootstrap {
  private readonly log = new Logger(CallLifecycleService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly ari: AriClient,
    private readonly sessions: CallSessions,
    private readonly webhooks: WebhooksService,
  ) {}

  /** Live-call state is in memory only; calls left non-terminal by a restart can't be controlled any more. */
  async onApplicationBootstrap() {
    const orphaned = await this.db
      .update(calls)
      .set({ status: "failed", hangupSource: "control", endedAt: new Date() })
      .where(
        inArray(calls.status, [
          "queued",
          "ringing",
          "in-progress",
        ] as CallStatus[]),
      )
      .returning({ uuid: calls.uuid });
    if (orphaned.length)
      this.log.warn(
        `marked ${orphaned.length} orphaned call(s) as failed after restart`,
      );
  }

  /** Originate the application leg of a session. Throws if ARI refuses. */
  async originateAppLeg(
    s: CallSession,
    channelId: string,
    args: string,
    application = s.application,
    extraHeaders: string | null | undefined = s.extraHeaders,
  ) {
    await this.ari.originate({
      endpoint: buildAppDial(application, {
        callUuid: s.callUuid,
        toNumber: s.toNumber,
        fromNumber: s.fromNumber,
        direction: s.direction,
        gatewayEndpoint: s.gateway.sipUser,
        extraHeaders,
      }),
      app: this.ari.app,
      appArgs: args,
      callerId: s.direction === "inbound" ? s.fromNumber : s.toNumber,
      timeout: APP_LEG_TIMEOUT_S,
      channelId,
    });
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

  async setStatus(callUuid: string, status: CallStatus) {
    await this.db.update(calls).set({ status }).where(eq(calls.uuid, callUuid));
  }

  /** Re-read the stored row and POST it; the webhook payload is always the DB row. */
  async emitRecorded(s: CallSession, event: WebhookEvent) {
    const [call] = await this.db
      .select()
      .from(calls)
      .where(eq(calls.uuid, s.callUuid))
      .limit(1);
    if (call) this.webhooks.emit(s.application.webhookUrl, event, call);
  }

  /** Alerting: emitted once per call even though ARI can repeat ChannelStateChange. */
  async markRinging(s: CallSession) {
    if (s.ringingNotified) return;
    s.ringingNotified = true;
    await this.setStatus(s.callUuid, "ringing");
    await this.emitRecorded(s, "call.ringing");
  }

  async markAnswered(s: CallSession) {
    if (s.answered) return;
    s.answered = true;
    this.clearWatchdog(s);
    await this.db
      .update(calls)
      .set({ status: "in-progress", answeredAt: new Date() })
      .where(eq(calls.uuid, s.callUuid));
    await this.emitRecorded(s, "call.answered");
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
    await Promise.all(hangups);
    if (s.bridgeId) await this.ari.destroyBridge(s.bridgeId);

    await this.db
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
      .where(eq(calls.uuid, s.callUuid));
    const [call] = await this.db
      .select()
      .from(calls)
      .where(eq(calls.uuid, s.callUuid))
      .limit(1);
    if (call) {
      const event = TERMINAL_EVENT[call.status] ?? "call.completed";
      this.webhooks.emit(s.application.webhookUrl, event, call);
    }
    this.log.log(
      `call ${s.callUuid} ${call?.status} (cause=${end.cause} by ${end.source})`,
    );
  }

  isTerminal(status: CallStatus) {
    return TERMINAL.includes(status);
  }
}
