import { Injectable } from "@nestjs/common";
import type { Application } from "@gsm2sip-telephony/database";
import type { CallbackMethod } from "../callbacks/callback-types.js";
import { normalizeExtraHeaders } from "./extra-headers.js";

/**
 * The media configuration for one call. Outbound calls build it from the
 * create-call request (no application row); inbound calls and transfers build
 * it from the bound application.
 *
 * Stream attributes (`contentType`, `bidirectional`, `keepCallAlive`,
 * `statusCallbackUrl`, `extraHeaders`) are not here: the Answer URL response
 * carries them, matching Plivo/Vobiz.
 */
export interface CallMedia {
  /** Application id for inbound/transfer; null for outbound. */
  id: string | null;
  name: string;
  answerUrl: string;
  answerMethod: CallbackMethod;
  fallbackAnswerUrl: string | null;
  fallbackMethod: CallbackMethod;
  hangupUrl: string | null;
  hangupMethod: CallbackMethod;
  messageUrl: string | null;
  messageMethod: CallbackMethod;
  /** The owning account's V3 callback signing secret. */
  callbackSecret: string;
  /** Per-call `extraHeaders` for outbound; null for inbound. */
  extraHeaders: string | null;
  /** Outbound ring callback; null for inbound (Plivo/Vobiz have no inbound ring). */
  ringUrl: string | null;
  ringMethod: CallbackMethod;
}

/** Plivo/Vobiz-shaped outbound media: answer/ring/hangup URLs only. */
export interface OutboundMediaInput {
  answerUrl: string;
  answerMethod?: CallbackMethod;
  ringUrl?: string;
  ringMethod?: CallbackMethod;
  hangupUrl?: string;
  hangupMethod?: CallbackMethod;
  extraHeaders?: string;
}

@Injectable()
export class CallMediaFactory {
  /** Inbound calls and transfers: the application row owns the media config. */
  fromApplication(app: Application, callbackSecret: string): CallMedia {
    return {
      id: app.id,
      name: app.name,
      answerUrl: app.answerUrl,
      answerMethod: app.answerMethod ?? "POST",
      fallbackAnswerUrl: app.fallbackAnswerUrl,
      fallbackMethod: app.fallbackMethod ?? "POST",
      hangupUrl: app.hangupUrl ?? app.answerUrl,
      hangupMethod: app.hangupMethod ?? "POST",
      messageUrl: app.messageUrl,
      messageMethod: app.messageMethod ?? "POST",
      callbackSecret,
      extraHeaders: null,
      ringUrl: null,
      ringMethod: "POST",
    };
  }

  /** Outbound calls: Plivo/Vobiz-shaped, websocket media only. */
  fromOutbound(input: OutboundMediaInput, callbackSecret: string): CallMedia {
    return {
      id: null,
      name: "outbound",
      answerUrl: input.answerUrl,
      answerMethod: input.answerMethod ?? "POST",
      fallbackAnswerUrl: null,
      fallbackMethod: "POST",
      hangupUrl: input.hangupUrl ?? null,
      hangupMethod: input.hangupMethod ?? "POST",
      messageUrl: null,
      messageMethod: "POST",
      callbackSecret,
      // Canonical internal form: the DTO accepts the `;`-separated wire form too.
      extraHeaders: normalizeExtraHeaders(input.extraHeaders),
      ringUrl: input.ringUrl ?? null,
      ringMethod: input.ringMethod ?? "POST",
    };
  }
}
