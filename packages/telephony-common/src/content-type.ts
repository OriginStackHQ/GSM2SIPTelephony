export const DEFAULT_CONTENT_TYPE = "audio/x-mulaw;rate=8000";

export interface ParsedContentType {
  base: string;
  params: Record<string, string>;
}

export function parseContentType(raw: string): ParsedContentType {
  const [base, ...rest] = raw.split(";");
  const params: Record<string, string> = {};
  for (const part of rest) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    params[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return { base: base.trim().toLowerCase(), params };
}

/** The wire protocol is 8 kHz μ-law only; L16 is not supported. */
export function contentTypeProblem(
  raw: string | null | undefined,
): string | null {
  const { base, params } = parseContentType(raw || DEFAULT_CONTENT_TYPE);
  if (base !== "audio/x-mulaw") return "contentType must be audio/x-mulaw";
  if (params.rate && params.rate !== "8000")
    return "contentType rate must be 8000";
  return null;
}

/** True for a bare or parameterised `audio/x-mulaw` at 8 kHz. */
export function isMulaw(raw: string | null | undefined, sampleRate: unknown) {
  const { base, params } = parseContentType(raw || "");
  return (
    base === "audio/x-mulaw" &&
    Number(sampleRate) === 8000 &&
    (!params.rate || params.rate === "8000")
  );
}

/** Canonical value stored on an application/grant. */
export function canonicalContentType(raw: string | null | undefined): string {
  if (!raw) return DEFAULT_CONTENT_TYPE;
  const { params } = parseContentType(raw);
  return `audio/x-mulaw;rate=${params.rate || "8000"}`;
}
