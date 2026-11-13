import type { Application } from "@gsm2sip-telephony/database";

export interface DialContext {
  callUuid: string;
  /** Call-perspective numbers, mirroring the gateway headers: inbound to=SIM from=caller; outbound from=SIM to=destination. */
  toNumber: string;
  fromNumber: string;
  /** Asterisk endpoint name of the gateway, e.g. "1001". */
  gatewayEndpoint: string;
  /**
   * Plivo-style `key1=value1,key2=value2` bot context. Sent as the
   * `extra_headers` variable so chan_websocket appends it to the media
   * WebSocket query string, matching Plivo's Start Stream payload.
   */
  extraHeaders?: string | null;
}

const enc = encodeURIComponent; // matches the dialplan's URIENCODE()

/**
 * Dial string for the APPLICATION leg.
 *  - websocket: chan_websocket client connection, same v() parameters the old dialplan passed
 *    (call_id, to_number, from_number, from=PJSIP/<gateway>) and slin16 media.
 *  - sip: the stored PJSIP dial string as-is.
 */
export function buildAppDial(
  app: Pick<Application, "targetType" | "targetUri">,
  ctx: DialContext,
): string {
  if (app.targetType === "sip") return app.targetUri;
  const v = [
    `call_id=${enc(ctx.callUuid)}`,
    `to_number=${enc(ctx.toNumber)}`,
    `from_number=${enc(ctx.fromNumber)}`,
    `from=${enc("PJSIP/" + ctx.gatewayEndpoint)}`,
  ];
  if (ctx.extraHeaders) v.push(`extra_headers=${enc(ctx.extraHeaders)}`);
  return `WebSocket/${app.targetUri}/c(slin16)v(${v.join(",")})`;
}

/** Dial string for the GSM leg of an outbound call: R-URI user must be the +E.164 (gateway contract). */
export const buildGsmDial = (toNumber: string, gatewayEndpoint: string) =>
  `PJSIP/${toNumber}@${gatewayEndpoint}`;

/** Strip "PJSIP/" and any "-0000001a" channel suffix: "PJSIP/1001-0000001a" -> "1001". */
export function normalizeEndpoint(raw: string): string {
  return raw.replace(/^PJSIP\//, "").replace(/-[0-9a-f]{8}$/i, "");
}
