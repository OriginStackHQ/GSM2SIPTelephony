import { createHash } from "crypto";

/** Asterisk's default auth realm; the HA1 must use the same realm. */
export const SIP_REALM = "asterisk";

/** HA1 for SIP digest auth: MD5(username:realm:password). */
export function sipHa1(
  username: string,
  password: string,
  realm = SIP_REALM,
): string {
  return createHash("md5")
    .update(`${username}:${realm}:${password}`)
    .digest("hex");
}
