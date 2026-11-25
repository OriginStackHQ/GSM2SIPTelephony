export interface UrlPolicy {
  /** `ALLOW_INSECURE_WS`: permit ws:// and http:// (local development only). */
  allowInsecure?: boolean;
}

/**
 * The DTO schemas are built at module load, before ConfigService exists. The
 * service sets the validated policy at startup; the default is production-safe.
 */
let allowInsecure = false;

export function setUrlPolicy(policy: UrlPolicy): void {
  allowInsecure = Boolean(policy.allowInsecure);
}

export function urlPolicy(): UrlPolicy {
  return { allowInsecure };
}

const CONTROL = /[\s\u0000-\u001f\u007f]/;

/** Human-readable reason an answerUrl is invalid, or `null` when it is valid. */
export function answerUrlProblem(
  uri: string,
  policy: UrlPolicy = {},
): string | null {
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
