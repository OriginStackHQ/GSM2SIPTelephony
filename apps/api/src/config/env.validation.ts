import { z } from "zod";

/**
 * Environment contract for the control API. Parsed while the config module
 * loads, so a missing or malformed value fails the process at boot instead of
 * surfacing later as a runtime error.
 */
export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    PORT: z.coerce.number().int().positive().default(3080),
    /** Structured JSON logs (true) or human-readable logs (false). */
    LOG_JSON: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),

    DATABASE_URL: z
      .url()
      .refine(
        (v) => /^postgres(ql)?:\/\//.test(v),
        "must be a postgresql:// URL",
      ),

    /** Public `POST /v1/accounts`; set false to make signup operator-only. */
    SIGNUP_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    /** Signup throttle, per client IP (millisecond TTL). */
    SIGNUP_RATE_LIMIT: z.coerce.number().int().positive().default(5),
    SIGNUP_RATE_TTL_MS: z.coerce.number().int().positive().default(3_600_000),

    ARI_URL: z.url().default("http://localhost:8088"),
    ARI_USER: z.string().default("control"),
    ARI_PASSWORD: z.string().default(""),
    ARI_APP: z.string().default("gsm2sip"),

    SIP_PUBLIC_HOST: z.string().default("127.0.0.1"),

    CALL_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
    MESSAGE_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),

    /** AES-256-GCM key for Answer-URL secrets; base64 or any 32+ char string. */
    WS_CREDENTIAL_KEY: z.string().min(32),
    /** Comma-separated hosts exempt from the private-range SSRF check. */
    WS_ALLOWED_HOSTS: z.string().default(""),
    /** Permit ws:// and http:// Answer URLs (local development only). */
    ALLOW_INSECURE_WS: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    ANSWER_URL_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
    /** Shared secret the edge presents as `x-edge-token` on internal endpoints. */
    MEDIA_EDGE_TOKEN: z.string().min(16).optional(),
    /** Optional edge health URL; when set, `/health` checks the media edge too. */
    MEDIA_EDGE_HEALTH_URL: z.url().optional(),

    // ---- Recording storage (S3 / S3-compatible; no local fallback) ----
    /** Required: the API refuses to boot without recording storage. */
    S3_BUCKET: z.string().min(1),
    S3_REGION: z.string().default("us-east-1"),
    /** Internal S3/MinIO endpoint the API connects to. */
    S3_ENDPOINT_URL: z.string().min(1),
    /** Host used in presigned download URLs (MinIO behind NAT). */
    S3_PUBLIC_URL: z.string().min(1),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    S3_RECORDINGS_PREFIX: z.string().default("recordings"),
    RECORDING_URL_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
    /** Shared volume where Asterisk writes finished recording files. */
    ASTERISK_RECORDING_DIR: z.string().default("/var/spool/asterisk/recording"),
    /** Optional public base URL, used to build absolute recording URLs. */
    API_PUBLIC_URL: z.string().default(""),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") return;
    if (!env.ARI_PASSWORD)
      ctx.addIssue({
        code: "custom",
        path: ["ARI_PASSWORD"],
        message: "ARI_PASSWORD is required in production",
      });
    if (!env.MEDIA_EDGE_TOKEN)
      ctx.addIssue({
        code: "custom",
        path: ["MEDIA_EDGE_TOKEN"],
        message: "MEDIA_EDGE_TOKEN is required in production",
      });
  });

export type Env = z.infer<typeof envSchema>;
