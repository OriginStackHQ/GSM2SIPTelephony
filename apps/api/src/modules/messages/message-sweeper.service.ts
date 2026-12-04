import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { and, eq, lt } from "drizzle-orm";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  messages,
  type Application,
  type Message,
} from "@gsm2sip-telephony/database";
import { AccountsService } from "../accounts/accounts.service.js";
import { MessagesService } from "./messages.service.js";

/**
 * The gateway keeps an outbound SMS in its outbox for 24 h (`SmsOutbox.EXPIRY_MS`)
 * and then prunes it; once it is gone no report can ever arrive. One extra hour
 * of margin keeps this sweep from racing a report the phone is still retrying.
 */
const GATEWAY_SMS_EXPIRY_MS = 24 * 60 * 60 * 1000;
export const QUEUED_SMS_TIMEOUT_MS = GATEWAY_SMS_EXPIRY_MS + 60 * 60 * 1000;
export const STALE_SMS_ERROR = "no report from gateway";

/** Fails outbound SMS rows that can no longer receive a delivery report. */
@Injectable()
export class MessageSweeperService implements OnApplicationBootstrap {
  private readonly log = new Logger(MessageSweeperService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly messages: MessagesService,
    private readonly accounts: AccountsService,
  ) {}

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
  @Cron("*/10 * * * *", { waitForCompletion: true })
  async sweepStaleOutbound(): Promise<void> {
    const stale = await this.db.transaction(async (tx) => {
      const rows = await tx
        .update(messages)
        .set({
          status: "failed",
          error: STALE_SMS_ERROR,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(messages.direction, "outbound"),
            eq(messages.status, "queued"),
            lt(
              messages.createdAt,
              new Date(Date.now() - QUEUED_SMS_TIMEOUT_MS),
            ),
          ),
        )
        .returning();
      const out: { message: Message; app: Application | null }[] = [];
      for (const m of rows)
        out.push({
          message: m,
          app: await this.messages.appFor(tx, m),
        });
      return out;
    });
    if (!stale.length) return;
    for (const { message, app } of stale)
      this.messages.notifyCallback(
        await this.accounts.callbackSecret(message.accountId),
        app,
        message,
        "message.failed",
      );
    this.log.warn(`marked ${stale.length} stale queued SMS as failed`);
  }
}
