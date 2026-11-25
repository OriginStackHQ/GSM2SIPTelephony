import type {
  MessageDirection,
  MessageStatus,
} from "@gsm2sip-telephony/database";
import type { CallbackParams } from "../callbacks/callback-types.js";

/** The message fields every SMS callback carries. */
export interface CallbackMessage {
  messageUuid: string;
  fromNumber: string;
  toNumber: string;
  direction: MessageDirection;
  status: MessageStatus;
  body?: string | null;
  parts?: number | null;
  error?: string | null;
}

/** Events that trigger a `messageUrl` callback. */
export type MessageEvent =
  | "message.initiated"
  | "message.sent"
  | "message.submitted"
  | "message.delivered"
  | "message.undelivered"
  | "message.failed"
  | "message.received";

/** Our event names map to the outbound `Status` values (`sent` included). */
const MESSAGE_STATUS: Record<string, string> = {
  "message.initiated": "queued",
  "message.sent": "sent",
  "message.submitted": "submitted",
  "message.delivered": "delivered",
  "message.undelivered": "undelivered",
  "message.failed": "failed",
  "message.received": "received",
};

/** Inbound SMS carries `Text`; outbound status reports carry `Units`. */
export function messageCallback(
  message: CallbackMessage,
  event: MessageEvent,
): CallbackParams {
  const outbound = message.direction === "outbound";
  return {
    From: message.fromNumber,
    To: message.toNumber,
    MessageUUID: message.messageUuid,
    Type: "sms",
    Direction: message.direction,
    Event: event,
    Status: MESSAGE_STATUS[event] ?? message.status,
    ...(outbound ? { Units: message.parts ?? 1 } : {}),
    ...(outbound ? {} : { Text: message.body ?? "" }),
    ...(message.error ? { ErrorReason: message.error } : {}),
  };
}
