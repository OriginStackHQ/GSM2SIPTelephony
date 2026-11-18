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
import { AriClient } from "../ari/ari.client.js";
import type {
  ChannelDestroyedEvent,
  ChannelStateChangeEvent,
  StasisStartEvent,
} from "../ari/ari.types.js";
import { CallLifecycleService, WATCHDOG_MS } from "./call-lifecycle.service.js";
import { CallSession, CallSessions } from "./call-sessions.js";
import { normalizeEndpoint } from "./dial-string.js";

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

    const base = {
      uuid: callUuid,
      direction: "inbound" as const,
      fromNumber: from || "unknown",
      toNumber: to || "unknown",
      number: num?.msisdn ?? null,
      gatewayId: gateway?.id ?? num?.gatewayId ?? null,
      applicationId: app?.id ?? null,
    };

    if (!gateway || !num?.enabled || !app?.enabled) {
      await this.db.insert(calls).values({
        ...base,
        status: "failed",
        hangupSource: "unrouted",
        hangupCause: 21,
        endedAt: new Date(),
      });
      this.log.warn(
        `unrouted inbound call to ${to} via ${endpoint}: hangup 21`,
      );
      await this.ari.hangup(gsmChannelId, 21);
      return;
    }

    try {
      await this.db.insert(calls).values({ ...base, status: "ringing" });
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
    const session: CallSession = {
      callUuid,
      direction: "inbound",
      gsmChannelId,
      appChannelId: `app-${callUuid}`,
      application: app,
      gateway,
      fromNumber: from,
      toNumber: to,
      answered: false,
      ended: false,
      extraHeaders: app.extraHeaders ?? null,
    };
    this.sessions.add(session);
    await this.life.emitRecorded(session, "call.initiated");
    await this.life.markRinging(session);

    // Without 180 the gateway gives up after ~30 s of silence ("no ringing from the server").
    await this.ari.ring(gsmChannelId);
    session.bridgeId = (await this.ari.createBridge(`call-${callUuid}`)).id;
    this.life.armWatchdog(session, WATCHDOG_MS);
    try {
      await this.life.originateAppLeg(
        session,
        session.appChannelId,
        `app-leg,${callUuid}`,
      );
    } catch (e) {
      this.log.error(
        `application leg refused for ${app.name}: ${(e as Error).message}`,
      );
      await this.life.safeFinalize(session, { cause: 38, source: "app" });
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
    s.bridgeId = (await this.ari.createBridge(`call-${callUuid}`)).id;
    await this.ari.addToBridge(s.bridgeId, [gsmChannelId]);
    this.life.armWatchdog(s, WATCHDOG_MS); // app leg must come up
    try {
      await this.life.originateAppLeg(s, s.appChannelId, `app-leg,${callUuid}`);
    } catch (e) {
      this.log.error(
        `application leg refused for ${s.application.name}: ${(e as Error).message}`,
      );
      await this.life.safeFinalize(s, { cause: 38, source: "app" });
    }
  }

  private async appLegAnswered(appChannelId: string, callUuid: string) {
    const s = this.sessions.get(callUuid);
    if (!s || s.ended || !s.bridgeId) {
      await this.ari.hangup(appChannelId, 16);
      return;
    }

    if (s.direction === "inbound") {
      await this.ari.answer(s.gsmChannelId); // caller hears the bot from here on
      await this.ari.addToBridge(s.bridgeId, [s.gsmChannelId, appChannelId]);
      await this.life.markAnswered(s);
    } else {
      await this.ari.addToBridge(s.bridgeId, [appChannelId]);
      this.life.clearWatchdog(s);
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

    const old = s.appChannelId;
    const pending = s.pendingTransfer;
    if (pending.timer) clearTimeout(pending.timer);
    s.application = pending.application;
    s.extraHeaders = pending.extraHeaders ?? null;
    s.pendingTransfer = undefined;
    this.sessions.unbind(old); // retire first so its ChannelDestroyed doesn't end the call
    s.appChannelId = newChannelId;
    this.sessions.bind(newChannelId, s, "app");
    await this.ari.addToBridge(s.bridgeId, [newChannelId]);
    await this.ari.removeFromBridge(s.bridgeId, old);
    await this.ari.hangup(old, 16);
    await this.db
      .update(calls)
      .set({ applicationId: s.application.id })
      .where(eq(calls.uuid, callUuid));
    this.log.log(
      `call ${callUuid} transferred to application ${s.application.name}`,
    );
  }
}
