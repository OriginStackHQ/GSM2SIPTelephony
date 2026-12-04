import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { randomUUID } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import { isE164 } from "../../common/utils/e164.js";
import { isUuid } from "../../common/utils/uuid.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  gateways,
  messages,
  numbers,
  type MessageStatus,
  type NewMessage,
} from "@gsm2sip-telephony/database";
import type { TextMessageReceivedEvent } from "../ari/ari.types.js";
import { AccountsService } from "../accounts/accounts.service.js";
import { GatewaysService } from "../gateways/gateways.service.js";
import type { MessageEvent } from "./message-callback.js";
import { MessagesService } from "./messages.service.js";
import {
  headerMap,
  parseEncoding,
  parseSmsTime,
  reportStatus,
  statusesBelow,
} from "./sms-headers.js";

const parseParts = (raw: string | undefined): number | null =>
  parseInt(raw ?? "", 10) || null;

/** One callback per delivery-report transition; the report's status picks the event. */
const REPORT_EVENT: Partial<Record<MessageStatus, MessageEvent>> = {
  submitted: "message.submitted",
  delivered: "message.delivered",
  undelivered: "message.undelivered",
  failed: "message.failed",
};

/** Inbound MESSAGE handling: announcements, delivery reports, received SMS. */
@Injectable()
export class MessageEventsService {
  private readonly log = new Logger(MessageEventsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly gateways: GatewaysService,
    private readonly messages: MessagesService,
    private readonly accounts: AccountsService,
  ) {}

  /**
   * Every SIP MESSAGE from a gateway lands here. Three kinds, told apart by header:
   *   X-GW-Event   -> device announcement after REGISTER
   *   X-SMS-Event  -> delivery report for an SMS we sent
   *   (neither)    -> an SMS received on a number
   */
  @OnEvent("ari.TextMessageReceived")
  async onText(ev: TextMessageReceivedEvent) {
    try {
      const sipUser = ev.endpoint.resource;
      const h = headerMap(ev.message.variables);
      if (h["x-gw-event"])
        return await this.gateways.handleAnnouncement(sipUser, h);
      if (h["x-sms-event"]) return await this.onReport(sipUser, h);
      return await this.onInbound(sipUser, ev.message.body, h);
    } catch (e) {
      this.log.error(`TextMessageReceived failed: ${(e as Error).message}`);
    }
  }

  private async onReport(sipUser: string, h: Record<string, string>) {
    const id = h["x-sms-id"];
    const status = reportStatus(h["x-sms-event"]);
    if (!isUuid(id) || !status)
      return void this.log.warn(
        `ignoring SMS report id=${id} event=${h["x-sms-event"]}`,
      );

    // Only the gateway that sent the message may report on it, and it must
    // belong to the same account as the message.
    const [owner] = await this.db
      .select({
        sipUser: gateways.sipUser,
        accountId: messages.accountId,
        gatewayAccountId: gateways.accountId,
      })
      .from(messages)
      .innerJoin(gateways, eq(messages.gatewayId, gateways.id))
      .where(and(eq(messages.uuid, id), eq(messages.direction, "outbound")))
      .limit(1);
    if (
      !owner ||
      owner.sipUser !== sipUser ||
      owner.accountId !== owner.gatewayAccountId
    )
      return void this.log.warn(
        `ignoring SMS report id=${id} from ${sipUser}: not the owning gateway`,
      );

    const patch: Partial<NewMessage> = { status, updatedAt: new Date() };
    const parts = parseParts(h["x-sms-parts"]);
    if (parts !== null) patch.parts = parts;
    const encoding = parseEncoding(h["x-sms-encoding"]);
    if (encoding) patch.encoding = encoding;
    const reportedAt = parseSmsTime(h["x-sms-at"]);
    if (reportedAt) patch.reportedAt = reportedAt;
    if (h["x-sms-smsc"]) patch.smsc = h["x-sms-smsc"].slice(0, 64);
    if (h["x-sms-status"]) patch.smscStatus = h["x-sms-status"].slice(0, 32);
    if (h["x-sms-reason"]) patch.error = h["x-sms-reason"];

    // One conditional UPDATE: a concurrent lower-ranked report cannot win the
    // read-then-write race, and a final state is never left.
    const result = await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(messages)
        .set(patch)
        .where(
          and(
            eq(messages.uuid, id),
            eq(messages.direction, "outbound"),
            inArray(messages.status, statusesBelow(status)),
          ),
        )
        .returning();
      if (!updated) return null;
      const event = REPORT_EVENT[updated.status];
      if (!event) return { message: updated, app: null, event: null };
      return {
        message: updated,
        app: await this.messages.appFor(tx, updated),
        event,
      };
    });
    if (!result) return;
    if (result.event)
      this.messages.notifyCallback(
        await this.accounts.callbackSecret(result.message.accountId),
        result.app,
        result.message,
        result.event,
      );
  }

  private async onInbound(
    sipUser: string,
    body: string,
    h: Record<string, string>,
  ) {
    const fromNumber = h["x-sms-from"];
    const toNumber = h["x-sms-to"];
    if (!isE164(fromNumber) || !isE164(toNumber))
      return void this.log.warn(
        `dropping MESSAGE without +E.164 X-SMS-From/To (from ${sipUser})`,
      );

    // The gateway retries until acknowledged, so the same X-SMS-Id can arrive
    // twice; the insert is the dedupe point (a pre-check would race).
    const incomingId = h["x-sms-id"];
    const id = isUuid(incomingId) ? incomingId : randomUUID();

    const [num] = await this.db
      .select({
        accountId: numbers.accountId,
        gatewayId: numbers.gatewayId,
        applicationId: numbers.applicationId,
        numberEnabled: numbers.enabled,
        gatewayEnabled: gateways.enabled,
        gatewayAccountId: gateways.accountId,
        sipUser: gateways.sipUser,
      })
      .from(numbers)
      .innerJoin(gateways, eq(numbers.gatewayId, gateways.id))
      .where(eq(numbers.msisdn, toNumber))
      .limit(1);
    if (
      !num ||
      !num.numberEnabled ||
      !num.gatewayEnabled ||
      num.sipUser !== sipUser ||
      num.accountId !== num.gatewayAccountId
    ) {
      this.log.warn(
        `dropping MESSAGE to ${toNumber} from ${sipUser}: ` +
          "number or gateway is unknown, disabled, or belongs to another gateway",
      );
      return;
    }

    const result = await this.db.transaction(async (tx) => {
      const [m] = await tx
        .insert(messages)
        .values({
          uuid: id,
          accountId: num.accountId,
          direction: "inbound",
          fromNumber,
          toNumber,
          body,
          status: "received",
          parts: parseParts(h["x-sms-parts"]),
          encoding: parseEncoding(h["x-sms-encoding"]),
          // The gateway's arrival time, not our processing time. Falls back to
          // the column default when the header is missing or malformed.
          createdAt: parseSmsTime(h["x-sms-received"]),
          gatewayId: num.gatewayId,
          applicationId: num.applicationId,
        })
        .onConflictDoNothing({ target: messages.uuid })
        .returning();
      if (!m) return null;
      return {
        message: m,
        app: await this.messages.appFor(tx, m),
      };
    });
    if (!result) return;
    this.messages.notifyCallback(
      await this.accounts.callbackSecret(result.message.accountId),
      result.app,
      result.message,
      "message.received",
    );
  }
}
