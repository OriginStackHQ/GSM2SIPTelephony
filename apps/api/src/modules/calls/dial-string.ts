import type { Application, CallDirection } from "@gsm2sip-telephony/database";

export interface DialContext {
  callUuid: string;
  /** Call-perspective numbers, mirroring the gateway headers: inbound to=number from=caller; outbound from=number to=destination. */
  toNumber: string;
  fromNumber: string;
  /** Drives the application's prompt; the media leg carries it explicitly. */
  direction: CallDirection;
  /** Asterisk endpoint name of the gateway, e.g. "1001". */
  gatewayEndpoint: string;
  /**
   * `key1=value1,key2=value2` application context. Sent as the
   * `extraHeaders` variable so chan_websocket appends it to the media
   * WebSocket query string.
   */
  extraHeaders?: string | null;
  /** Opaque media grant the edge redeems; websocket targets only. */
  grantId?: string;
  /** websocket media codec (μ-law). */
  codec?: "ulaw";
}

/**
 * chan_websocket validates `v()` names/values with `ast_uri_verify_encoded()`
 * (alphanumerics and `-_.+`, or `%XX`). `encodeURIComponent` leaves
 * `! ' ( ) * ~` literal, so escape them too; `+` stays `%2B` (applications decode a
 * literal `+` as a space).
 */
export const encodeDialValue = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*~]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );

/**
 * Dial string for the APPLICATION leg.
 *  - websocket: the stable `[edge]` section; the per-call URL travels in the
 *    grant, so Asterisk config never changes per application.
 *  - sip: the stored PJSIP dial string as-is.
 */
export function buildAppDial(
  app: Pick<Application, "targetType" | "answerUrl">,
  ctx: DialContext,
): string {
  if (app.targetType === "sip") return app.answerUrl;
  const enc = encodeDialValue;
  if (!ctx.grantId || !ctx.codec)
    throw new Error("websocket dial requires a media grant and codec");
  const v = [
    `grant=${enc(ctx.grantId)}`,
    `callId=${enc(ctx.callUuid)}`,
    `toNumber=${enc(ctx.toNumber)}`,
    `fromNumber=${enc(ctx.fromNumber)}`,
    `gateway=${enc("PJSIP/" + ctx.gatewayEndpoint)}`,
    `direction=${enc(ctx.direction)}`,
  ];
  if (ctx.extraHeaders) v.push(`extraHeaders=${enc(ctx.extraHeaders)}`);
  return `WebSocket/edge/c(${ctx.codec})v(${v.join(",")})f(json)`;
}

/** Dial string for the GSM leg of an outbound call: R-URI user must be the +E.164 (gateway contract). */
export const buildGsmDial = (toNumber: string, gatewayEndpoint: string) =>
  `PJSIP/${toNumber}@${gatewayEndpoint}`;

/** Strip "PJSIP/" and any "-0000001a" channel suffix: "PJSIP/1001-0000001a" -> "1001". */
export function normalizeEndpoint(raw: string): string {
  return raw.replace(/^PJSIP\//, "").replace(/-[0-9a-f]{8}$/i, "");
}
