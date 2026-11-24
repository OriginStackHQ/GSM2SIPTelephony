import { lookup } from "dns/promises";
import { isIP } from "net";
import ipaddr from "ipaddr.js";

export interface UrlPolicy {
  /** Permit ws:// and http:// (local development only). */
  allowInsecure?: boolean;
}

/** answer/callback use https; media uses wss. */
export type UrlKind = "answer" | "media" | "callback";

const CONTROL = /[\s\u0000-\u001f\u007f]/;

function embeddedV4(bytes: number[], offset: number): string {
  return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
}

/**
 * Reject anything that is not a public unicast address. IPv4-mapped, NAT64
 * and 6to4 addresses are unwrapped so their embedded IPv4 is checked too.
 */
export const isPrivateAddress = (ip: string): boolean => {
  // Zone IDs (`fe80::1%eth0`) are not part of the address.
  const clean = ip.split("%")[0];
  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.parse(clean);
  } catch {
    return true;
  }

  if (addr.kind() === "ipv6") {
    const v6 = addr as ipaddr.IPv6;
    const range = v6.range();
    if (range === "ipv4Mapped")
      return isPrivateAddress(v6.toIPv4Address().toString());
    const bytes = v6.toByteArray();
    if (range === "rfc6052") return isPrivateAddress(embeddedV4(bytes, 12));
    if (range === "6to4") return isPrivateAddress(embeddedV4(bytes, 2));
    return range !== "unicast";
  }

  return addr.range() !== "unicast";
};

/** Shape check for an Answer URL (`https`), media URL (`wss`) or callback (`https`). */
export function urlShapeProblem(
  raw: string,
  kind: UrlKind,
  policy: UrlPolicy = {},
): string | null {
  if (raw.length > 500) return "URL is too long (max 500)";
  if (CONTROL.test(raw)) return "URL contains whitespace or control characters";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "URL must be absolute";
  }
  const secure = kind === "media" ? "wss:" : "https:";
  const insecure = kind === "media" ? "ws:" : "http:";
  if (policy.allowInsecure) {
    if (url.protocol !== secure && url.protocol !== insecure)
      return `URL must use ${secure} (or ${insecure} in development)`;
  } else if (url.protocol !== secure) {
    return `URL must use ${secure}`;
  }
  if (url.username || url.password) return "URL must not contain userinfo";
  if (url.hash) return "URL must not contain a fragment";
  if (!url.hostname) return "URL must name a host";
  return null;
}

/**
 * Resolve at call time and reject loopback/private/link-local/multicast unless
 * the hostname is explicitly allowlisted. Shape first (cheap), then DNS.
 */
export async function assertSafeUrl(
  raw: string,
  kind: UrlKind,
  policy: UrlPolicy = {},
  allowedHosts: string[] = [],
): Promise<void> {
  const problem = urlShapeProblem(raw, kind, policy);
  if (problem) throw new Error(problem);
  const host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (allowedHosts.includes(host)) return;
  if (isIP(host)) {
    if (isPrivateAddress(host))
      throw new Error(`refusing private host ${host}`);
    return;
  }
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`cannot resolve ${host}`);
  }
  if (!addresses.length) throw new Error(`cannot resolve ${host}`);
  for (const { address } of addresses)
    if (isPrivateAddress(address))
      throw new Error(`refusing private address for ${host}`);
}
