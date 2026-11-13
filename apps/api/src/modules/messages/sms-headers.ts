import type { MessageStatus } from "@gsm2sip-telephony/database";

/** ARI TextMessageReceived carries SIP headers as message variables; compare names case-insensitively.
 *  Asterisk 22 sends `variables` as an object; older/test payloads send `[{key,value}]`. Accept both. */
export type SmsVariables =
  { key: string; value: string }[] | Record<string, string>;

export function headerMap(vars?: SmsVariables): Record<string, string> {
  const out: Record<string, string> = {};
  if (!vars) return out;
  if (Array.isArray(vars)) {
    for (const v of vars) out[v.key.toLowerCase()] = v.value;
  } else {
    for (const [k, v] of Object.entries(vars)) out[k.toLowerCase()] = v;
  }
  return out;
}

/** Gateway delivery-report events (GatewayService.kt sendSmsReport): submitted | failed | delivered | undelivered. */
export function reportStatus(event: string): MessageStatus | null {
  switch (event.toLowerCase()) {
    case "submitted":
      return "submitted";
    case "delivered":
      return "delivered";
    case "undelivered":
      return "undelivered";
    case "failed":
      return "failed";
    default:
      return null;
  }
}

const RANK: Record<MessageStatus, number> = {
  queued: 0,
  received: 0,
  submitted: 1,
  delivered: 2,
  undelivered: 2,
  failed: 2,
};

/** Reports can arrive out of order or be retried; never move a message backwards or off a final state. */
export const canAdvance = (from: MessageStatus, to: MessageStatus) =>
  RANK[to] > RANK[from];
