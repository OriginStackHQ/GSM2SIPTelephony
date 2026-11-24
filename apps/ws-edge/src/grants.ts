import { config } from "./config.js";
import type { Grant } from "./wire.js";

export async function redeem(grantId: string, callId: string): Promise<Grant> {
  const res = await fetch(
    `${config.apiInternalUrl}/internal/media-grants/${encodeURIComponent(grantId)}/redeem`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-edge-token": config.edgeToken,
      },
      body: JSON.stringify({ callId }),
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!res.ok) throw new Error(`grant redeem failed: HTTP ${res.status}`);
  return (await res.json()) as Grant;
}

const grantCache = new Map<string, { grant: Grant; at: number }>();
const GRANT_CACHE_MAX = 10_000;
/** Matches the API's 12 h media-grant TTL. */
const GRANT_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export function cachedGrant(id: string): Grant | undefined {
  const entry = grantCache.get(id);
  if (!entry) return undefined;
  if (Date.now() - entry.at > GRANT_CACHE_TTL_MS) {
    grantCache.delete(id);
    return undefined;
  }
  return entry.grant;
}

export function cacheGrant(id: string, grant: Grant) {
  if (grantCache.size >= GRANT_CACHE_MAX)
    grantCache.delete(grantCache.keys().next().value!);
  grantCache.set(id, { grant, at: Date.now() });
}

/** Drop the cached grant only if it is still the one the relay used. */
export function forgetGrant(id: string, grant: Grant) {
  if (grantCache.get(id)?.grant === grant) grantCache.delete(id);
}
