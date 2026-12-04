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
import { AccountsService } from "../accounts/accounts.service.js";
import { ApplicationsService } from "../applications/applications.service.js";
import { AriClient } from "../ari/ari.client.js";
import { CallbacksService } from "../callbacks/callbacks.service.js";
import { findNumberWithGateway } from "../numbers/number-lookup.js";
import { SendMessageDto } from "./dto/messages.dto.js";
import { messageCallback, type MessageEvent } from "./message-callback.js";
import { measureSms } from "./sms-measure.js";
import { AppConfig } from "../../config/configuration.js";

@Injectable()
export class MessagesService {
  private readonly sipHost: string;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly apps: ApplicationsService,
    private readonly ari: AriClient,
    private readonly callbacks: CallbacksService,
    private readonly accounts: AccountsService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.sipHost = config.getOrThrow("gateway.sipPublicHost", { infer: true });
  }

  // ------------------------------------------------------------ outbound

  /** PLAN §6.4: SIP MESSAGE to the gateway; X-SMS-Id lets its delivery reports refer back to this row. */
  async send(accountId: string, dto: SendMessageDto) {
    const row = await findNumberWithGateway(this.db, dto.fromNumber);
    if (!row || row.number.accountId !== accountId)
      throw new NotFoundException("number not found");
    const { number: num, gateway } = row;
    if (!num.enabled || !gateway.enabled)
      throw new BadRequestException("number or its gateway is disabled");

    const app = await this.apps.getEntity(accountId, dto.applicationId);
    if (!app.enabled) throw new BadRequestException("application is disabled");
    if (!(await this.apps.canUseForOutbound(accountId, dto.applicationId, num)))
      throw new ForbiddenException(
        "application is not authorised to send from this number",
      );
    const callbackSecret = await this.accounts.callbackSecret(accountId);

    const uuid = randomUUID();
    // ARI's sendMessage is 202 with a null body, so the gateway's 202
    // X-SMS-Parts/X-SMS-Encoding never reach us. Measure locally with the same
    // rules Android uses, and store it before the first callback fires.
    const measure = measureSms(dto.text);
    const [created] = await this.db
      .insert(messages)
      .values({
        uuid,
        accountId,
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
    this.notifyCallback(callbackSecret, app, created, "message.initiated");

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
      const [failed] = await this.db
        .update(messages)
        .set({
          status: "failed",
          error: (e as Error).message.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(messages.uuid, uuid))
        .returning();
      if (failed)
        this.notifyCallback(callbackSecret, app, failed, "message.failed");
      throw new BadGatewayException(
        `could not hand message to Asterisk: ${(e as Error).message}`,
      );
    }

    // A fast delivery report may already have advanced the row. Only emit
    // message.sent while it is still queued.
    const [sent] = await this.db
      .select()
      .from(messages)
      .where(and(eq(messages.uuid, uuid), eq(messages.status, "queued")))
      .limit(1);
    if (sent) this.notifyCallback(callbackSecret, app, sent, "message.sent");
    return this.get(accountId, uuid);
  }

  async get(accountId: string, uuid: string) {
    const [m] = await this.db
      .select()
      .from(messages)
      .where(and(eq(messages.uuid, uuid), eq(messages.accountId, accountId)))
      .limit(1);
    if (!m) throw new NotFoundException("message not found");
    return m;
  }

  async list(
    accountId: string,
    direction?: MessageDirection,
    limit = 50,
    cursor?: string,
  ) {
    const take = clampLimit(limit);
    const page = cursor ? decodeCursor(cursor) : undefined;
    const rows = await this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.accountId, accountId),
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

  /** Load the message's application (for `messageUrl` callbacks) in the caller's transaction. */
  async appFor(tx: Transaction, m: Message): Promise<Application | null> {
    if (!m.applicationId) return null;
    // Read through the caller's transaction, not the shared pool.
    const [app] = await tx
      .select()
      .from(applications)
      .where(
        and(
          eq(applications.id, m.applicationId),
          eq(applications.accountId, m.accountId),
        ),
      )
      .limit(1);
    return app ?? null;
  }

  /** Form/query callbacks to the application's `messageUrl`. */
  notifyCallback(
    secret: string | null,
    app: Application | null,
    m: Message,
    event: MessageEvent,
  ) {
    if (!app?.messageUrl) return;
    this.callbacks.notify(
      secret,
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
