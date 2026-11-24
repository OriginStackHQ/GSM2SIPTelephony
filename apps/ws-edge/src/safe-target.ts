import {
  assertSafeUrl,
  isPrivateAddress,
} from "@gsm2sip-telephony/telephony-common";

export { isPrivateAddress };

/** Re-check the bot media URI immediately before connecting. */
export const assertSafeTargetUrl = (
  raw: string,
  allowedHosts: string[] = [],
  allowInsecure = false,
) => assertSafeUrl(raw, "media", { allowInsecure }, allowedHosts);

/** Re-check a status callback URL immediately before delivering it. */
export const assertSafeCallbackUrl = (
  raw: string,
  allowedHosts: string[] = [],
  allowInsecure = false,
) => assertSafeUrl(raw, "callback", { allowInsecure }, allowedHosts);
