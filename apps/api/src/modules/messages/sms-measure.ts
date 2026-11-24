import type { MessageEncoding } from "@gsm2sip-telephony/database";

/**
 * GSM 03.38 default alphabet (3GPP TS 23.038). Characters outside this set
 * force the whole message to UCS-2, which is what the gateway reports in
 * `X-SMS-Encoding` and what Android's `SmsMessage.calculateLength` decides.
 */
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);

/** GSM 03.38 extension table: each character costs two septets. */
const GSM7_EXTENSION = new Set([
  "\f",
  "^",
  "{",
  "}",
  "\\",
  "[",
  "]",
  "~",
  "|",
  "€",
]);

export interface SmsMeasure {
  parts: number;
  encoding: Extract<MessageEncoding, "GSM7" | "UCS2">;
}

/**
 * Mirrors Android's `SmsMessage.calculateLength(text, false)` so the API can
 * record the same part count and encoding the gateway returns in its 202.
 * ARI's `sendMessage` is 202 with a null body, so the SIP response headers are
 * not available here.
 */
export function measureSms(text: string): SmsMeasure {
  let septets = 0;
  let gsm7 = true;
  for (const ch of text) {
    if (GSM7_BASIC.has(ch)) septets += 1;
    else if (GSM7_EXTENSION.has(ch)) septets += 2;
    else {
      gsm7 = false;
      break;
    }
  }

  if (gsm7) {
    return {
      parts: septets <= 160 ? 1 : Math.ceil(septets / 153),
      encoding: "GSM7",
    };
  }

  // UCS-2 counts UTF-16 code units: a surrogate pair (emoji) is two.
  const units = text.length;
  return {
    parts: units <= 70 ? 1 : Math.ceil(units / 67),
    encoding: "UCS2",
  };
}
