const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Credentials and the internal token are mandatory: the edge must not run open. */
const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
};

export const config = {
  port: num("PORT", 8080),
  apiInternalUrl: (process.env.API_INTERNAL_URL ?? "http://api:3080").replace(
    /\/$/,
    "",
  ),
  edgeToken: required("MEDIA_EDGE_TOKEN"),
  edgeUser: required("MEDIA_EDGE_USER"),
  edgePassword: required("MEDIA_EDGE_PASSWORD"),
  maxMessageBytes: num("MAX_MESSAGE_BYTES", 65500),
  connectTimeoutMs: num("CONNECT_TIMEOUT_MS", 3000),
  queueMs: num("OUTBOUND_QUEUE_MS", 2000),
  statusTimeoutMs: num("STATUS_TIMEOUT_MS", 2000),
  allowInsecureWs: /^true$/i.test(process.env.ALLOW_INSECURE_WS ?? ""),
  allowedHosts: (process.env.WS_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) =>
      h
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, ""),
    )
    .filter(Boolean),
};
