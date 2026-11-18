import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import { Cron } from "@nestjs/schedule";
import { randomUUID } from "crypto";
import { and, desc, eq, lt } from "drizzle-orm";
import { isE164 } from "../../common/utils/e164.js";
import { clampLimit } from "../../common/utils/pagination.js";
import { isUuid } from "../../common/utils/uuid.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  gateways,
  messages,
  numbers,
  type Message,
  type MessageDirection,
  type MessageStatus,
  type NewMessage,
} from "@gsm2sip-telephony/database";
import { ApplicationsService } from "../applications/applications.service.js";
import { AriClient } from "../ari/ari.client.js";
import type { TextMessageReceivedEvent } from "../ari/ari.types.js";
import { GatewaysService } from "../gateways/gateways.service.js";
import { findNumberWithGateway } from "../numbers/number-lookup.js";
import {
  WebhooksService,
  type WebhookEvent,
} from "../webhooks/webhooks.service.js";
import { SendMessageDto } from "./dto/messages.dto.js";
import { canAdvance, headerMap, reportStatus } from "./sms-headers.js";
import { AppConfig } from "../../config/configuration.js";

const parseParts = (raw: string | undefined): number | null =>
  parseInt(raw ?? "", 10) || null;

/**
 * The gateway keeps an outbound SMS in its outbox for 24 h (`SmsOutbox.EXPIRY_MS`)
 * and then prunes it; once it is gone no report can ever arrive. One extra hour
 * of margin keeps this sweep from racing a report the phone is still retrying.
 */
const GATEWAY_SMS_EXPIRY_MS = 24 * 60 * 60 * 1000;
export const QUEUED_SMS_TIMEOUT_MS = GATEWAY_SMS_EXPIRY_MS + 60 * 60 * 1000;
export const STALE_SMS_ERROR = "no report from gateway";

/** One webhook per delivery-report transition; the report's status picks the event. */
const REPORT_EVENT: Partial<Record<MessageStatus, WebhookEvent>> = {
  submitted: "message.submitted",
  delivered: "message.delivered",
  undelivered: "message.undelivered",
  failed: "message.failed",
};

@Injectable()
export class MessagesService implements OnApplicationBootstrap {
  private readonly log = new Logger(MessagesService.name);
  private readonly sipHost: string;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly apps: ApplicationsService,
    private readonly gateways: GatewaysService,
    private readonly ari: AriClient,
    private readonly webhooks: WebhooksService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.sipHost = config.getOrThrow("gateway.sipPublicHost", { infer: true });
  }

  // ------------------------------------------------------------ housekeeping

  onApplicationBootstrap() {
    return this.sweepStaleOutbound();
  }

  /**
   * A `queued` row means no delivery report has arrived yet. Past the gateway's
   * own expiry nothing can report on it any more, so it would otherwise sit
   * `queued` forever (and block anyone watching for completion).
   *
   * Rows are swept at boot too: an outage may have hidden the expiry.
   */
  @Cron("*/10 * * * *")
  async sweepStaleOutbound(): Promise<void> {
    const stale = await this.db
      .update(messages)
      .set({ status: "failed", error: STALE_SMS_ERROR, updatedAt: new Date() })
      .where(
        and(
          eq(messages.direction, "outbound"),
          eq(messages.status, "queued"),
          lt(messages.createdAt, new Date(Date.now() - QUEUED_SMS_TIMEOUT_MS)),
        ),
      )
      .returning();
    for (const m of stale) await this.notify(m, "message.failed");
    if (stale.length)
      this.log.warn(`marked ${stale.length} stale queued SMS as failed`);
  }

  // ------------------------------------------------------------ outbound

  /** PLAN §6.4: SIP MESSAGE to the gateway; X-SMS-Id lets its delivery reports refer back to this row. */
  async send(dto: SendMessageDto) {
    const row = await findNumberWithGateway(this.db, dto.fromNumber);
    if (!row)
      throw new BadRequestException(`${dto.fromNumber} is not a known number`);
    const { number: num, gateway } = row;
    if (!num.enabled || !gateway.enabled)
      throw new BadRequestException("number or its gateway is disabled");

    if (dto.applicationId) {
      await this.apps.get(dto.applicationId);
      if (!(await this.apps.canUseForOutbound(dto.applicationId, num)))
        throw new ForbiddenException(
          "application is not authorised to send from this number",
        );
    }

    const uuid = randomUUID();
    await this.db.insert(messages).values({
      uuid,
      direction: "outbound",
      fromNumber: dto.fromNumber,
      toNumber: dto.toNumber,
      body: dto.text,
      status: "queued",
      gatewayId: num.gatewayId,
      applicationId: dto.applicationId ?? num.applicationId,
    });
    await this.notify(await this.get(uuid), "message.initiated");
    try {
      await this.ari.sendMessage({
        to: `pjsip:${gateway.sipUser}`,
        from: `sip:${dto.fromNumber}@${this.sipHost}`,
        body: dto.text,
        variables: {
          "X-SMS-Id": uuid,
          "X-SMS-From": dto.fromNumber,
          "X-SMS-To": dto.toNumber,
        },
      });
    } catch (e) {
      await this.db
        .update(messages)
        .set({
          status: "failed",
          error: (e as Error).message.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(messages.uuid, uuid));
      await this.notify(await this.get(uuid), "message.failed");
      throw new BadGatewayException(
        `could not hand message to Asterisk: ${(e as Error).message}`,
      );
    }
    await this.notify(await this.get(uuid), "message.sent");
    return this.get(uuid);
  }

  async get(uuid: string) {
    const [m] = await this.db
      .select()
      .from(messages)
      .where(eq(messages.uuid, uuid))
      .limit(1);
    if (!m) throw new NotFoundException("message not found");
    return m;
  }

  list(direction?: string, limit = 50) {
    const take = clampLimit(limit);
    const dir: MessageDirection | undefined =
      direction === "inbound" || direction === "outbound"
        ? direction
        : undefined;
    return this.db
      .select()
      .from(messages)
      .where(dir ? eq(messages.direction, dir) : undefined)
      .orderBy(desc(messages.createdAt))
      .limit(take);
  }

  // ------------------------------------------------------------ inbound (ARI)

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
      if (h["x-sms-event"]) return await this.onReport(h);
      return await this.onInbound(sipUser, ev.message.body, h);
    } catch (e) {
      this.log.error(`TextMessageReceived failed: ${(e as Error).message}`);
    }
  }

  private async onReport(h: Record<string, string>) {
    const id = h["x-sms-id"];
    const status = reportStatus(h["x-sms-event"]);
    if (!isUuid(id) || !status)
      return void this.log.warn(
        `ignoring SMS report id=${id} event=${h["x-sms-event"]}`,
      );

    const [m] = await this.db
      .select()
      .from(messages)
      .where(and(eq(messages.uuid, id), eq(messages.direction, "outbound")))
      .limit(1);
    if (!m || !canAdvance(m.status, status)) return;

    const patch: Partial<NewMessage> = { status, updatedAt: new Date() };
    patch.parts = parseParts(h["x-sms-parts"]) ?? m.parts;
    if (h["x-sms-reason"]) patch.error = h["x-sms-reason"];

    const [updated] = await this.db
      .update(messages)
      .set(patch)
      .where(eq(messages.uuid, id))
      .returning();
    if (!updated) return;
    const event = REPORT_EVENT[updated.status];
    if (event) await this.notify(updated, event);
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
        gatewayId: numbers.gatewayId,
        applicationId: numbers.applicationId,
        numberEnabled: numbers.enabled,
        gatewayEnabled: gateways.enabled,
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
      num.sipUser !== sipUser
    ) {
      this.log.warn(
        `dropping MESSAGE to ${toNumber} from ${sipUser}: ` +
          "number or gateway is unknown, disabled, or belongs to another gateway",
      );
      return;
    }

    const [m] = await this.db
      .insert(messages)
      .values({
        uuid: id,
        direction: "inbound",
        fromNumber,
        toNumber,
        body,
        status: "received",
        parts: parseParts(h["x-sms-parts"]),
        gatewayId: num.gatewayId,
        applicationId: num.applicationId,
      })
      .onConflictDoNothing({ target: messages.uuid })
      .returning();
    if (!m) return;
    await this.notify(m, "message.received");
  }

  private async notify(m: Message, event: WebhookEvent) {
    if (!m.applicationId) return;
    const app = await this.apps.get(m.applicationId).catch(() => null);
    this.webhooks.emit(app?.webhookUrl, event, m);
  }
}
