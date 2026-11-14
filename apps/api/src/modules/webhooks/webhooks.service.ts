import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHmac, randomUUID } from "crypto";
import { toSnake } from "../../common/interceptors/snake-case.interceptor.js";
import { AppConfig } from "../../config/configuration.js";

export type WebhookEvent =
  | "call.initiated"
  | "call.ringing"
  | "call.answered"
  | "call.completed"
  | "call.busy"
  | "call.no_answer"
  | "call.failed"
  | "call.canceled"
  | "message.initiated"
  | "message.sent"
  | "message.submitted"
  | "message.delivered"
  | "message.undelivered"
  | "message.failed"
  | "message.received";

/**
 * Fire-and-forget JSON POST to an application's webhook_url, HMAC-SHA256 signed
 * in `X-GSM2SIP-Signature` (hex of the raw body). 3 attempts, 1 s / 4 s backoff.
 * Each event gets one `id` that is reused by every retry attempt, so consumers
 * can dedupe at-least-once delivery.
 */
@Injectable()
export class WebhooksService {
  private readonly log = new Logger(WebhooksService.name);
  private readonly secret: string;

  constructor(config: ConfigService<AppConfig, true>) {
    this.secret = config.getOrThrow("webhookSecret", { infer: true });
  }

  emit(
    url: string | null | undefined,
    event: WebhookEvent,
    data: unknown,
  ): void {
    if (!url) return;
    void this.deliver(url, randomUUID(), event, data);
  }

  private async deliver(
    url: string,
    id: string,
    event: WebhookEvent,
    data: unknown,
  ) {
    const body = JSON.stringify({
      id,
      event,
      at: new Date().toISOString(),
      data: toSnake(data),
    });
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-GSM2SIP-Event": event,
      "X-GSM2SIP-Event-Id": id,
    };
    if (this.secret)
      headers["X-GSM2SIP-Signature"] = createHmac("sha256", this.secret)
        .update(body)
        .digest("hex");

    const permanent = (status: number) =>
      status >= 400 && status < 500 && status !== 408 && status !== 429;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(5_000),
        });
        if (res.ok) return;
        if (permanent(res.status)) {
          this.log.warn(
            `webhook ${event} (${id}) -> ${url}: HTTP ${res.status}; not retrying`,
          );
          return;
        }
        this.log.warn(
          `webhook ${event} (${id}) -> ${url}: HTTP ${res.status} (attempt ${attempt})`,
        );
      } catch (e) {
        this.log.warn(
          `webhook ${event} (${id}) -> ${url}: ${(e as Error).message} (attempt ${attempt})`,
        );
      }
      if (attempt < 3)
        await new Promise((r) => setTimeout(r, 1000 * 4 ** (attempt - 1)));
    }
  }
}
