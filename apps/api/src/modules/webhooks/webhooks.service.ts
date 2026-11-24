import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { HttpClient, InjectHttpClient } from "@nestjs/http-client";
import {
  NonRetryableMessageError,
  OnOutboxMessage,
  Outbox,
  type OutboxHandlerContext,
} from "@nestjs/outbox";
import type { Transaction } from "@gsm2sip-telephony/database";
import { createHmac } from "crypto";
import { AppConfig } from "../../config/configuration.js";
import { assertSafeUrl, urlShapeProblem } from "../calls/safe-url.js";

export type WebhookEvent =
  | "call.initiated"
  | "call.ringing"
  | "call.answered"
  | "call.completed"
  | "call.busy"
  | "call.no-answer"
  | "call.failed"
  | "call.cancelled"
  | "message.initiated"
  | "message.sent"
  | "message.submitted"
  | "message.delivered"
  | "message.undelivered"
  | "message.failed"
  | "message.received";

/** What is stored in the outbox and replayed on every delivery attempt. */
export interface WebhookPayload {
  url: string;
  event: WebhookEvent;
  /** The event time, kept stable across retries. */
  at: string;
  data: unknown;
}

const TOPIC = "webhook";
const CONSUMER = "webhook-http";

/**
 * Durable JSON webhooks. `enqueue()` writes the event to the outbox in the caller's
 * transaction, so it is sent only if the business write commits; the outbox relay then
 * retries it with backoff and dead-letters it when the budget is spent.
 *
 * The wire format is unchanged: HMAC-SHA256 of the raw body in
 * `X-GSM2SIP-Signature`, with `X-GSM2SIP-Event` and a stable `X-GSM2SIP-Event-Id`.
 */
@Injectable()
export class WebhooksService {
  private readonly log = new Logger(WebhooksService.name);
  private readonly secret: string;
  private readonly allowedHosts: string[];
  private readonly allowInsecure: boolean;

  constructor(
    private readonly outbox: Outbox<Transaction>,
    @InjectHttpClient("webhooks") private readonly http: HttpClient,
    config: ConfigService<AppConfig, true>,
  ) {
    this.secret = config.getOrThrow("webhookSecret", { infer: true });
    this.allowedHosts = config.getOrThrow("security.allowedHosts", {
      infer: true,
    });
    this.allowInsecure = config.getOrThrow("security.allowInsecureWs", {
      infer: true,
    });
  }

  /**
   * Queue a webhook in the caller's transaction. A null URL is a no-op, so callers
   * do not need to branch on whether the application configured one.
   */
  async enqueue(
    tx: Transaction,
    url: string | null | undefined,
    event: WebhookEvent,
    data: unknown,
    key?: string | null,
  ): Promise<void> {
    if (!url) return;
    await this.outbox.add(tx, {
      topic: TOPIC,
      key: key ?? null,
      payload: {
        url,
        event,
        at: new Date().toISOString(),
        data,
      } satisfies WebhookPayload,
    });
  }

  /** Wake the relay after the transaction commits instead of waiting for its poll. */
  notify(): void {
    this.outbox.notify();
  }

  /** Outbox handler: one HTTP attempt. Throwing lets the relay retry. */
  @OnOutboxMessage(TOPIC, { consumer: CONSUMER })
  async deliver(
    payload: WebhookPayload,
    ctx: OutboxHandlerContext,
  ): Promise<void> {
    await this.send(payload, ctx.message.id, ctx.signal);
  }

  private async send(
    payload: WebhookPayload,
    id: string,
    signal: AbortSignal,
  ): Promise<void> {
    // Shape errors are permanent: retrying a malformed or insecure URL cannot help.
    const problem = urlShapeProblem(payload.url, "answer", {
      allowInsecure: this.allowInsecure,
    });
    if (problem) {
      this.log.warn(
        `webhook ${payload.event} (${id}) -> ${payload.url}: ${problem}; dropped`,
      );
      throw new NonRetryableMessageError(problem);
    }

    try {
      await assertSafeUrl(
        payload.url,
        "answer",
        { allowInsecure: this.allowInsecure },
        this.allowedHosts,
      );
    } catch (e) {
      const message = (e as Error).message;
      // A private destination is a configuration error; a DNS failure may recover.
      if (message.startsWith("refusing private")) {
        this.log.warn(
          `webhook ${payload.event} (${id}) -> ${payload.url}: ${message}; dropped`,
        );
        throw new NonRetryableMessageError(message);
      }
      throw new Error(message);
    }

    const body = JSON.stringify({
      id,
      event: payload.event,
      at: payload.at,
      data: payload.data,
    });
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-GSM2SIP-Event": payload.event,
      "X-GSM2SIP-Event-Id": id,
    };
    if (this.secret)
      headers["X-GSM2SIP-Signature"] = createHmac("sha256", this.secret)
        .update(body)
        .digest("hex");

    const res = await this.http.post<Response>(payload.url, {
      headers,
      body,
      // A redirect would bypass the SSRF check above.
      redirect: "error",
      signal,
      responseType: "response",
      throwOnHttpError: false,
    });
    await res.data.body?.cancel().catch(() => undefined);

    if (res.ok) return;
    const permanent =
      res.status >= 400 &&
      res.status < 500 &&
      res.status !== 408 &&
      res.status !== 429;
    const message = `webhook ${payload.event} (${id}) -> ${payload.url}: HTTP ${res.status}`;
    if (permanent) {
      this.log.warn(`${message}; not retrying`);
      throw new NonRetryableMessageError(message);
    }
    throw new Error(message);
  }
}
