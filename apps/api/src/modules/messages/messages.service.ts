import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  clampLimit,
  decodeCursor,
  encodeCursor,
} from "../../common/utils/pagination.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  applications,
  messages,
  type Application,
  type Message,
  type MessageDirection,
  type Transaction,
} from "@gsm2sip-telephony/database";
import { ApplicationsService } from "../applications/applications.service.js";
import { AriClient } from "../ari/ari.client.js";
import { CallbacksService } from "../callbacks/callbacks.service.js";
import { findNumberWithGateway } from "../numbers/number-lookup.js";
import {
  WebhooksService,
  type WebhookEvent,
} from "../webhooks/webhooks.service.js";
import { SendMessageDto } from "./dto/messages.dto.js";
import { messageCallback } from "./message-callback.js";
import { measureSms } from "./sms-measure.js";
import { AppConfig } from "../../config/configuration.js";

@Injectable()
export class MessagesService {
  private readonly sipHost: string;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly apps: ApplicationsService,
    private readonly ari: AriClient,
    private readonly webhooks: WebhooksService,
    private readonly callbacks: CallbacksService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.sipHost = config.getOrThrow("gateway.sipPublicHost", { infer: true });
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

    const app = await this.apps.getEntity(dto.applicationId);
    if (!app.enabled) throw new BadRequestException("application is disabled");
    if (!(await this.apps.canUseForOutbound(dto.applicationId, num)))
      throw new ForbiddenException(
        "application is not authorised to send from this number",
      );

    const uuid = randomUUID();
    // ARI's sendMessage is 202 with a null body, so the gateway's 202
    // X-SMS-Parts/X-SMS-Encoding never reach us. Measure locally with the same
    // rules Android uses, and store it before the first webhook fires.
    const measure = measureSms(dto.text);
    const created = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(messages)
        .values({
          uuid,
          direction: "outbound",
          fromNumber: dto.fromNumber,
          toNumber: dto.toNumber,
          body: dto.text,
          status: "queued",
          parts: measure.parts,
          encoding: measure.encoding,
          gatewayId: num.gatewayId,
          applicationId: dto.applicationId,
        })
        .returning();
      await this.webhooks.enqueue(
        tx,
        app.webhookUrl,
        "message.initiated",
        row,
        uuid,
      );
      return row;
    });
    this.webhooks.notify();
    this.notifyCallback(app, created, "message.initiated");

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
      const failed = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .update(messages)
          .set({
            status: "failed",
            error: (e as Error).message.slice(0, 500),
            updatedAt: new Date(),
          })
          .where(eq(messages.uuid, uuid))
          .returning();
        if (row)
          await this.webhooks.enqueue(
            tx,
            app.webhookUrl,
            "message.failed",
            row,
            uuid,
          );
        return row;
      });
      this.webhooks.notify();
      if (failed) this.notifyCallback(app, failed, "message.failed");
      throw new BadGatewayException(
        `could not hand message to Asterisk: ${(e as Error).message}`,
      );
    }

    // A fast delivery report may already have advanced the row. Only emit
    // message.sent while it is still queued, and lock the row so the report
    // cannot commit ahead of this event (the outbox orders per key by commit).
    const sent = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(messages)
        .where(and(eq(messages.uuid, uuid), eq(messages.status, "queued")))
        .for("update")
        .limit(1);
      if (!row) return null;
      await this.webhooks.enqueue(
        tx,
        app.webhookUrl,
        "message.sent",
        row,
        uuid,
      );
      return row;
    });
    if (sent) {
      this.webhooks.notify();
      this.notifyCallback(app, sent, "message.sent");
    }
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

  async list(direction?: MessageDirection, limit = 50, cursor?: string) {
    const take = clampLimit(limit);
    const page = cursor ? decodeCursor(cursor) : undefined;
    const rows = await this.db
      .select()
      .from(messages)
      .where(
        and(
          direction ? eq(messages.direction, direction) : undefined,
          page
            ? sql`(${messages.createdAt}, ${messages.uuid}) < (${new Date(page.at)}, ${page.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.uuid))
      .limit(take + 1);
    const hasMore = rows.length > take;
    const data = hasMore ? rows.slice(0, take) : rows;
    const last = data[data.length - 1];
    return {
      data,
      nextCursor: hasMore ? encodeCursor(last.createdAt, last.uuid) : null,
    };
  }

  /** Wake the outbox relay after the caller's transaction commits. */
  notifyWebhooks() {
    this.webhooks.notify();
  }

  /** Queue the durable JSON webhook in the caller's transaction. */
  async enqueue(
    tx: Transaction,
    m: Message,
    event: WebhookEvent,
  ): Promise<Application | null> {
    if (!m.applicationId) return null;
    // Read through the caller's transaction, not the shared pool.
    const [app] = await tx
      .select()
      .from(applications)
      .where(eq(applications.id, m.applicationId))
      .limit(1);
    await this.webhooks.enqueue(tx, app?.webhookUrl, event, m, m.uuid);
    return app ?? null;
  }

  /** Form/query callbacks stay fire-and-forget; only the JSON webhook is durable. */
  notifyCallback(app: Application | null, m: Message, event: WebhookEvent) {
    if (!app?.messageUrl) return;
    this.callbacks.notify(
      app,
      { url: app.messageUrl, method: app.messageMethod },
      messageCallback(
        {
          messageUuid: m.uuid,
          fromNumber: m.fromNumber,
          toNumber: m.toNumber,
          direction: m.direction,
          status: m.status,
          body: m.body,
          parts: m.parts,
          error: m.error,
        },
        event,
      ),
      event,
    );
  }
}
