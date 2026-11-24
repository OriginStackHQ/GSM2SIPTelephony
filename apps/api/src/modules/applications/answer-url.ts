import type { TargetType } from "@gsm2sip-telephony/database";

export interface UrlPolicy {
  /** `ALLOW_INSECURE_WS`: permit ws:// and http:// (local development only). */
  allowInsecure?: boolean;
}

const CONTROL = /[\s\u0000-\u001f\u007f]/;
const SIP_DIAL = /^PJSIP\/\S+$/;

/** Human-readable reason an answerUrl is invalid, or `null` when it is valid. */
export function answerUrlProblem(
  type: TargetType,
  uri: string,
  policy: UrlPolicy = {},
): string | null {
  if (type === "sip")
    return SIP_DIAL.test(uri)
      ? null
      : "answerUrl must be a PJSIP dial string, e.g. PJSIP/2000";
  return urlProblem(uri, policy, "answerUrl");
}

/** Absolute http(s) URL with no userinfo or fragment. */
export function urlProblem(
  raw: string,
  policy: UrlPolicy = {},
  label = "URI",
): string | null {
  if (raw.length > 500) return `${label} is too long (max 500)`;
  if (CONTROL.test(raw))
    return `${label} contains whitespace or control characters`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return `${label} must be an absolute URL`;
  }
  if (policy.allowInsecure) {
    if (url.protocol !== "https:" && url.protocol !== "http:")
      return `${label} must use https:// (or http:// in development)`;
  } else if (url.protocol !== "https:") {
    return `${label} must use https://`;
  }
  if (url.username || url.password) return `${label} must not contain userinfo`;
  if (url.hash) return `${label} must not contain a fragment`;
  if (!url.hostname) return `${label} must name a host`;
  return null;
}
