import type {
  MessageEncoding,
  MessageStatus,
} from "@gsm2sip-telephony/database";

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

/**
 * `X-SMS-Received` / `X-SMS-At`: ISO 8601 UTC from the gateway
 * (`yyyy-MM-dd'T'HH:mm:ss'Z'`). An unparseable value is ignored so the row
 * keeps its database default instead of failing the whole message.
 */
export function parseSmsTime(raw: string | undefined): Date | undefined {
  if (!raw) return undefined;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const ENCODINGS = new Set<MessageEncoding>(["GSM7", "UCS2", "8BIT", "UNKNOWN"]);

/** `X-SMS-Encoding` from the gateway: GSM7 | UCS2 | 8BIT | UNKNOWN. */
export function parseEncoding(
  raw: string | undefined,
): MessageEncoding | undefined {
  const value = raw?.trim().toUpperCase() as MessageEncoding | undefined;
  return value && ENCODINGS.has(value) ? value : undefined;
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

/**
 * Statuses strictly below `to`. Used as a single conditional UPDATE
 * (`WHERE status IN (...)`) so two concurrent reports cannot read the same
 * row and let the lower-ranked one win.
 */
export const statusesBelow = (to: MessageStatus): MessageStatus[] =>
  (Object.keys(RANK) as MessageStatus[]).filter((s) => RANK[s] < RANK[to]);
