import type {
  Application,
  CallDirection,
} from "@gsm2sip-telephony/database";

export interface DialContext {
  callUuid: string;
  /** Call-perspective numbers, mirroring the gateway headers: inbound to=number from=caller; outbound from=number to=destination. */
  toNumber: string;
  fromNumber: string;
  /** Drives the bot's prompt; the media leg carries it explicitly. */
  direction: CallDirection;
  /** Asterisk endpoint name of the gateway, e.g. "1001". */
  gatewayEndpoint: string;
  /**
   * Plivo-style `key1=value1,key2=value2` bot context. Sent as the
   * `extraHeaders` variable so chan_websocket appends it to the media
   * WebSocket query string.
   */
  extraHeaders?: string | null;
}

const enc = encodeURIComponent; // matches the dialplan's URIENCODE()

/**
 * Dial string for the APPLICATION leg.
 *  - websocket: chan_websocket client connection, same v() parameters the old dialplan passed
 *    (callId, toNumber, fromNumber, gateway=PJSIP/<gateway>) and slin16 media.
 *  - sip: the stored PJSIP dial string as-is.
 */
export function buildAppDial(
  app: Pick<Application, "targetType" | "targetUri">,
  ctx: DialContext,
): string {
  if (app.targetType === "sip") return app.targetUri;
  const v = [
    `callId=${enc(ctx.callUuid)}`,
    `toNumber=${enc(ctx.toNumber)}`,
    `fromNumber=${enc(ctx.fromNumber)}`,
    `gateway=${enc("PJSIP/" + ctx.gatewayEndpoint)}`,
    `direction=${enc(ctx.direction)}`,
  ];
  if (ctx.extraHeaders) v.push(`extraHeaders=${enc(ctx.extraHeaders)}`);
  return `WebSocket/${app.targetUri}/c(slin16)v(${v.join(",")})`;
}

/** Dial string for the GSM leg of an outbound call: R-URI user must be the +E.164 (gateway contract). */
export const buildGsmDial = (toNumber: string, gatewayEndpoint: string) =>
  `PJSIP/${toNumber}@${gatewayEndpoint}`;

/** Strip "PJSIP/" and any "-0000001a" channel suffix: "PJSIP/1001-0000001a" -> "1001". */
export function normalizeEndpoint(raw: string): string {
  return raw.replace(/^PJSIP\//, "").replace(/-[0-9a-f]{8}$/i, "");
}
