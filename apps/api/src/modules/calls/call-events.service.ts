import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { isE164 } from "../../common/utils/e164.js";
import { isUniqueViolation } from "../../common/utils/pg-errors.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  applications,
  calls,
  gateways,
  numbers,
  type Application,
  type NumberEntity,
} from "@gsm2sip-telephony/database";
import { AccountsService } from "../accounts/accounts.service.js";
import { AriClient } from "../ari/ari.client.js";
import type {
  ChannelDestroyedEvent,
  ChannelStateChangeEvent,
  StasisStartEvent,
} from "../ari/ari.types.js";
import { CallLifecycleService, WATCHDOG_MS } from "./call-lifecycle.service.js";
import { CallMediaFactory } from "./call-media.js";
import { CallOriginationService } from "./call-origination.service.js";
import { CallSession, CallSessions } from "./call-sessions.js";
import { normalizeEndpoint } from "./dial-string.js";
import { AnswerUrlError } from "./answer-url.service.js";
import { RecordingsService } from "../recordings/recordings.service.js";

/**
 * Reacts to ARI events. Stasis args (see extensions.conf and CallsService):
 *   inbound       : [inbound, <X-GSM-To>, <X-GSM-From>, <endpoint>]   GSM caller, still ringing
 *   outbound      : [outbound, <callUuid>]                            GSM leg answered
 *   app-leg       : [app-leg, <callUuid>]                             application leg answered
 *   transfer-leg  : [transfer-leg, <callUuid>]                        replacement application leg answered
 */
@Injectable()
export class CallEventsService {
  private readonly log = new Logger(CallEventsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly ari: AriClient,
    private readonly sessions: CallSessions,
    private readonly life: CallLifecycleService,
    private readonly origination: CallOriginationService,
    private readonly mediaFactory: CallMediaFactory,
    private readonly accounts: AccountsService,
    private readonly recordings: RecordingsService,
  ) {}

  @OnEvent("ari.StasisStart")
  async onStasisStart(ev: StasisStartEvent) {
    const [kind, ...args] = ev.args;
    try {
      switch (kind) {
        case "inbound":
          return await this.inbound(ev.channel.id, args[0], args[1], args[2]);
        case "outbound":
          return await this.outboundAnswered(ev.channel.id, args[0]);
        case "app-leg":
          return await this.appLegAnswered(ev.channel.id, args[0]);
        case "transfer-leg":
          return await this.transferLegAnswered(ev.channel.id, args[0]);
        default:
          this.log.warn(
            `StasisStart with unknown args [${ev.args}] on ${ev.channel.id}`,
          );
          await this.ari.hangup(ev.channel.id, 21);
      }
    } catch (e) {
      this.log.error(`StasisStart(${kind}) failed: ${(e as Error).message}`);
      const found = this.sessions.findByChannel(ev.channel.id);
      if (found)
        await this.life.safeFinalize(found.session, {
          cause: 38,
          source: "control",
        });
      else await this.ari.hangup(ev.channel.id, 38);
    }
  }

  @OnEvent("ari.ChannelStateChange")
  async onStateChange(ev: ChannelStateChangeEvent) {
    const found = this.sessions.findByChannel(ev.channel.id);
    if (
      found?.role === "gsm" &&
      found.session.direction === "outbound" &&
      ev.channel.state === "Ringing" &&
      !found.session.answered
    ) {
      await this.life.markRinging(found.session);
    }
  }

  @OnEvent("ari.ChannelDestroyed")
  async onDestroyed(ev: ChannelDestroyedEvent) {
    const found = this.sessions.findByChannel(ev.channel.id);
    if (!found) return; // untracked or already retired (e.g. replaced during transfer)
    await this.life.safeFinalize(found.session, {
      cause: ev.cause,
      source: found.role,
    });
  }

  // ---------------------------------------------------------------- handlers

  private async inbound(
    gsmChannelId: string,
    to: string,
    from: string,
    rawEndpoint: string,
  ) {
    const callUuid = randomUUID();
    const endpoint = normalizeEndpoint(rawEndpoint ?? "");
    const [gateway] = await this.db
      .select()
      .from(gateways)
      .where(eq(gateways.sipUser, endpoint))
      .limit(1);

    // number -> application, resolved NOW from Postgres: rebinding needs no reload.
    let num: NumberEntity | undefined;
    let app: Application | undefined;
    if (isE164(to)) {
      const [row] = await this.db
        .select({ number: numbers, application: applications })
        .from(numbers)
        .leftJoin(applications, eq(numbers.applicationId, applications.id))
        .where(eq(numbers.msisdn, to))
        .limit(1);
      num = row?.number;
      app = row?.application ?? undefined;
    }

    // No gateway means no account to own the row: log and hang up without
    // persisting anything (every call row has a NOT NULL account_id).
    if (!gateway) {
      this.log.warn(
        `inbound call to ${to} via unknown endpoint ${endpoint}; hangup 21`,
      );
      await this.ari.hangup(gsmChannelId, 21);
      return;
    }

    // Never attribute another tenant's number or application to this
    // gateway's account, even on the failed row.
    const ownNumber =
      num && num.accountId === gateway.accountId ? num : undefined;
    const ownApp = app && app.accountId === gateway.accountId ? app : undefined;

    const base = {
      uuid: callUuid,
      accountId: gateway.accountId,
      direction: "inbound" as const,
      fromNumber: from || "unknown",
      toNumber: to || "unknown",
      number: ownNumber?.msisdn,
      gatewayId: gateway.id,
      applicationId: ownApp?.id,
    };

    if (
      !gateway.enabled ||
      !ownNumber?.enabled ||
      ownNumber.gatewayId !== gateway.id ||
      !ownApp?.enabled
    ) {
      await this.db.insert(calls).values({
        ...base,
        status: "failed",
        hangupSource: "unrouted",
        hangupCause: 21,
        endedAt: new Date(),
      });
      this.log.warn(
        `unrouted inbound call to ${to} via ${endpoint}: ` +
          "unknown number, gateway/account mismatch, or disabled gateway/number/app; hangup 21",
      );
      await this.ari.hangup(gsmChannelId, 21);
      return;
    }

    const session: CallSession = {
      callUuid,
      direction: "inbound",
      gsmChannelId,
      appChannelId: `app-${callUuid}`,
      media: this.mediaFactory.fromApplication(
        ownApp,
        await this.accounts.callbackSecret(gateway.accountId),
      ),
      gateway,
      fromNumber: from,
      toNumber: to,
      answered: false,
      ended: false,
      extraHeaders: null,
    };
    try {
      await this.db
        .insert(calls)
        .values({ ...base, status: "ringing" })
        .returning();
    } catch (e) {
      if (isUniqueViolation(e)) {
        // calls_one_live_per_number: the number is already on a call; 486 BUSY.
        this.log.warn(
          `inbound call to ${to} via ${endpoint}: number busy (486)`,
        );
        await this.ari.hangup(gsmChannelId, 17);
        return;
      }
      throw e;
    }
    this.sessions.add(session);
    if (session.ended) return;
    // The caller can hang up while the call row is being written; that
    // ChannelDestroyed arrives before the session exists, so check the
    // channel once more before ringing/originating an app leg.
    if (!(await this.ari.getChannel(gsmChannelId))) {
      await this.life.safeFinalize(session, { cause: 16, source: "gsm" });
      return;
    }
    await this.life.markRinging(session);
    if (session.ended) return;

    // Without 180 the gateway gives up after ~30 s of silence ("no ringing from the server").
    await this.ari.ring(gsmChannelId);
    if (session.ended) return;
    session.bridgeId = (await this.ari.createBridge(`call-${callUuid}`)).id;
    if (session.ended) {
      // The caller hung up while the bridge was being created; finalize() ran
      // before bridgeId existed, so drop it here.
      await this.ari.destroyBridge(session.bridgeId);
      return;
    }
    this.life.armWatchdog(session, WATCHDOG_MS);
    try {
      await this.origination.originateAppLeg(
        session,
        session.appChannelId,
        `app-leg,${callUuid}`,
        {
          onResolved: (r) => {
            if (r.record && !session.recordStarted)
              session.recordSpec = r.record;
          },
        },
      );
      if (session.ended) await this.ari.hangup(session.appChannelId, 16);
    } catch (e) {
      this.log.error(
        `application leg refused for ${ownApp.name}: ${(e as Error).message}`,
      );
      await this.life.safeFinalize(session, {
        cause: 38,
        source: e instanceof AnswerUrlError ? "answer_url" : "app",
      });
    }
  }

  private async outboundAnswered(gsmChannelId: string, callUuid: string) {
    const s = this.sessions.get(callUuid);
    if (!s || s.ended) {
      await this.ari.hangup(gsmChannelId, 16);
      return;
    }

    // The remote party picked up. Bring the application leg up and bridge once it answers.
    await this.life.markAnswered(s);
    if (s.ended) return;
    s.bridgeId = (await this.ari.createBridge(`call-${callUuid}`)).id;
    if (s.ended) {
      await this.ari.destroyBridge(s.bridgeId);
      return;
    }
    await this.ari.addToBridge(s.bridgeId, [gsmChannelId]);
    if (s.ended) return; // finalize() destroys the bridge
    this.life.armWatchdog(s, WATCHDOG_MS); // app leg must come up
    try {
      await this.origination.originateAppLeg(
        s,
        s.appChannelId,
        `app-leg,${callUuid}`,
        {
          onResolved: (r) => {
            if (r.record && !s.recordStarted) s.recordSpec = r.record;
          },
        },
      );
      if (s.ended) await this.ari.hangup(s.appChannelId, 16);
    } catch (e) {
      this.log.error(
        `application leg refused for ${s.media.name}: ${(e as Error).message}`,
      );
      await this.life.safeFinalize(s, {
        cause: 38,
        source: e instanceof AnswerUrlError ? "answer_url" : "app",
      });
    }
  }

  private async appLegAnswered(appChannelId: string, callUuid: string) {
    const s = this.sessions.get(callUuid);
    if (!s || s.ended || !s.bridgeId) {
      await this.ari.hangup(appChannelId, 16);
      return;
    }

    if (s.direction === "inbound") {
      await this.ari.answer(s.gsmChannelId); // caller hears the application from here on
      if (s.ended) {
        await this.ari.hangup(appChannelId, 16);
        return;
      }
      await this.ari.addToBridge(s.bridgeId, [s.gsmChannelId, appChannelId]);
      await this.life.markAnswered(s);
    } else {
      await this.ari.addToBridge(s.bridgeId, [appChannelId]);
      this.life.clearWatchdog(s);
    }
    await this.startXmlRecording(s);
  }

  private async startXmlRecording(s: CallSession): Promise<void> {
    const spec = s.recordSpec;
    if (!spec || s.recordStarted || !s.bridgeId) return;
    if (!spec.recordSession && !spec.startOnDialAnswer) return;
    s.recordStarted = true;
    try {
      await this.recordings.start({
        accountId: s.gateway.accountId,
        callUuid: s.callUuid,
        bridgeId: s.bridgeId,
        applicationId: s.media.id,
        fromNumber: s.fromNumber,
        toNumber: s.toNumber,
        dto: {
          timeLimit: spec.maxLength,
          fileFormat: "wav",
          callbackUrl: spec.callbackUrl,
          callbackMethod: spec.callbackMethod,
          recordChannelType: "mono",
        },
        action: spec.action,
        actionMethod: spec.actionMethod,
      });
    } catch (e) {
      s.recordStarted = false;
      this.log.warn(
        `could not start XML recording for ${s.callUuid}: ${(e as Error).message}`,
      );
    }
  }

  private async transferLegAnswered(newChannelId: string, callUuid: string) {
    const s = this.sessions.get(callUuid);
    if (
      !s ||
      s.ended ||
      !s.bridgeId ||
      s.pendingTransfer?.channelId !== newChannelId
    ) {
      await this.ari.hangup(newChannelId, 16);
      return;
    }

    const previous = s.appChannelId;
    const pending = s.pendingTransfer;
    if (pending.timer) clearTimeout(pending.timer);

    // Join the replacement leg BEFORE retiring the previous one: if the bridge
    // rejects it, the call keeps its current application instead of dying.
    try {
      await this.ari.addToBridge(s.bridgeId, [newChannelId]);
    } catch (e) {
      s.pendingTransfer = undefined;
      this.log.warn(
        `transfer leg ${newChannelId} for ${callUuid} could not join the bridge: ${(e as Error).message}`,
      );
      await this.ari.hangup(newChannelId, 16);
      return;
    }
    if (s.ended) {
      await this.ari.hangup(newChannelId, 16);
      return;
    }

    s.media = pending.media;
    s.extraHeaders = pending.extraHeaders;
    s.pendingTransfer = undefined;
    this.sessions.unbind(previous); // retire first so its ChannelDestroyed doesn't end the call
    s.appChannelId = newChannelId;
    this.sessions.bind(newChannelId, s, "app");
    await this.ari.removeFromBridge(s.bridgeId, previous);
    await this.ari.hangup(previous, 16);
    if (!s.recordSpec && pending.record) s.recordSpec = pending.record;
    await this.startXmlRecording(s);
    // The media transfer already succeeded; a DB hiccup must not tear the
    // call down through onStasisStart's catch.
    try {
      await this.db
        .update(calls)
        .set({ applicationId: s.media.id })
        .where(eq(calls.uuid, callUuid));
    } catch (e) {
      this.log.error(
        `call ${callUuid}: could not record transfer to ${s.media.name}: ${(e as Error).message}`,
      );
    }
    this.log.log(`call ${callUuid} transferred to application ${s.media.name}`);
  }
}
