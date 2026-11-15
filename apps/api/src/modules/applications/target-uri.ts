import type { TargetType } from "@gsm2sip-telephony/database";

const PATTERNS: Record<TargetType, RegExp> = {
  websocket: /^[A-Za-z0-9_-]+$/,
  sip: /^PJSIP\/\S+$/,
};

/** `targetUri` must match the application's `targetType`. */
export const isValidTargetUri = (type: TargetType, uri: string) =>
  PATTERNS[type].test(uri);

export const TARGET_URI_HINT: Record<TargetType, string> = {
  websocket:
    "targetUri must be a websocket_client.conf section name, e.g. pipecat",
  sip: "targetUri must be a PJSIP dial string, e.g. PJSIP/2000",
};
