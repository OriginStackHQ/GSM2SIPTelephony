import { createHmac, randomBytes } from "node:crypto";

export type CallbackMethod = "POST" | "GET";

export type CallbackValue = string | number | boolean | null | undefined;

export type CallbackParams = Record<string, CallbackValue> | URLSearchParams;

export interface V3SignatureInput {
  method: CallbackMethod;
  /** The configured callback URL, query string included; GET appends params to it. */
  url: string;
  params?: CallbackParams;
  /** HMAC key: the application's callback secret. */
  secret: string;
  nonce?: string;
}

export interface V3Signature {
  /** The final request URL: unchanged for POST, params appended for GET. */
  url: string;
  headers: {
    "X-GSM2SIP-Signature-V3": string;
    "X-GSM2SIP-Signature-V3-Nonce": string;
  };
}

function entries(params?: CallbackParams): [string, string][] {
  if (!params) return [];
  if (params instanceof URLSearchParams) return [...params.entries()];
  return Object.entries(params)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([name, value]) => [name, String(value)]);
}

type QueryMap = Map<string, string[]>;

function queryMap(search: string): QueryMap {
  const map: QueryMap = new Map();
  for (const [name, value] of new URLSearchParams(search)) {
    const list = map.get(name);
    if (list) list.push(value);
    else map.set(name, [value]);
  }
  return map;
}

function sortedQuery(map: QueryMap): string {
  return [...map.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => `${name}=${map.get(name)![0]}`)
    .join("&");
}

function grouped(params?: CallbackParams): QueryMap {
  const map: QueryMap = new Map();
  for (const [name, value] of entries(params)) {
    const list = map.get(name);
    if (list) list.push(value);
    else map.set(name, [value]);
  }
  return map;
}

function sortedParams(params?: CallbackParams): string {
  const map = grouped(params);
  return [...map.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) =>
      map
        .get(name)!
        .slice()
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((value) => name + value)
        .join(""),
    )
    .join("");
}

function decodedBase(url: string): string {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*:)\/\/([^/?#]*)([^?#]*)/.exec(url);
  if (!match) return url;
  let path = match[3];
  try {
    path = decodeURIComponent(path);
  } catch {
    path = match[3];
  }
  return `${match[1]}//${match[2]}${path}`;
}

function encodeQuery(map: QueryMap): string {
  return [...map.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap((name) =>
      map
        .get(name)!
        .map(
          (value) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
        ),
    )
    .join("&");
}

function appendParams(url: string, params: QueryMap): string {
  const query = encodeQuery(params);
  if (!query) return url;
  const separator =
    url.endsWith("?") || url.endsWith("&") ? "" : url.includes("?") ? "&" : "?";
  return `${url}${separator}${query}`;
}

/**
 * V3 signing string: the decoded URL (re-sorted query), then the sorted
 * `namevalue` pairs (POST only), then `.` + nonce.
 */
export function v3Payload(input: V3SignatureInput): string {
  const nonce = input.nonce ?? "";
  const parsed = new URL(input.url);
  const base = decodedBase(input.url);
  const query = queryMap(parsed.search);
  const params = sortedParams(input.params);

  if (input.method === "GET") {
    for (const [name, value] of entries(input.params))
      if (!query.has(name)) query.set(name, [value]);
    const ordered = sortedQuery(query);
    return `${base}${ordered ? `?${ordered}` : ""}.${nonce}`;
  }

  const ordered = sortedQuery(query);
  const baseWithQuery = ordered ? `${base}?${ordered}` : base;
  return ordered && params
    ? `${baseWithQuery}.${params}.${nonce}`
    : `${baseWithQuery}${params}.${nonce}`;
}

/** GSM2SIP V3 headers for a form/query callback. */
export function signV3(input: V3SignatureInput): V3Signature {
  const nonce = input.nonce ?? randomBytes(18).toString("base64url");
  const signature = createHmac("sha256", input.secret)
    .update(v3Payload({ ...input, nonce }))
    .digest("base64");

  let url = input.url;
  if (input.method === "GET") url = appendParams(url, grouped(input.params));

  return {
    url,
    headers: {
      "X-GSM2SIP-Signature-V3": signature,
      "X-GSM2SIP-Signature-V3-Nonce": nonce,
    },
  };
}
