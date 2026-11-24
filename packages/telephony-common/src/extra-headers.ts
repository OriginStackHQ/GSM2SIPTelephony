export const EXTRA_HEADERS_MAX = 1000;
const KEY = /^[A-Za-z0-9_.-]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

interface Pair {
  key: string;
  value: string;
}

export function parseExtraHeaders(raw: string | null | undefined): Pair[] {
  if (!raw) return [];
  return raw
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((segment) => {
      const i = segment.indexOf("=");
      if (i < 0) return { key: segment, value: "" };
      return { key: segment.slice(0, i), value: segment.slice(i + 1) };
    });
}

/** Validation reason for an internal `key1=value1,key2=value2` string. */
export function extraHeadersProblem(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  if (raw.length > EXTRA_HEADERS_MAX)
    return `extraHeaders is too long (max ${EXTRA_HEADERS_MAX})`;
  if (CONTROL.test(raw)) return "extraHeaders contains control characters";
  for (const { key, value } of parseExtraHeaders(raw)) {
    if (!KEY.test(key))
      return `extraHeaders key "${key}" must match [A-Za-z0-9_.-]+`;
    if (/[,;=]/.test(value))
      return `extraHeaders value for "${key}" must not contain , ; or =`;
  }
  return null;
}

/**
 * Canonical internal form. The wire and `<Stream>` use `;`, our dial/DTO use `,`;
 * accept both and emit `,`.
 */
export function normalizeExtraHeaders(
  raw: string | null | undefined,
): string | null {
  const pairs = parseExtraHeaders(raw);
  return pairs.length
    ? pairs.map((p) => `${p.key}=${p.value}`).join(",")
    : null;
}

/** Wire form: the same pairs separated by `;`. */
export const toWireHeaders = (
  internal: string | null | undefined,
): string | null => normalizeExtraHeaders(internal)?.replace(/,/g, ";") ?? null;
