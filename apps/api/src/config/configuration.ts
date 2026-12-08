import { envSchema } from "./env.validation.js";

export interface AppConfig {
  port: number;
  logging: { json: boolean };
  signup: { enabled: boolean; rateLimit: number; rateTtlMs: number };
  db: { url: string };
  ari: { url: string; user: string; password: string; app: string };
  gateway: { sipPublicHost: string };
  retention: {
    callDays: number;
    messageDays: number;
  };
  security: {
    credentialKey: string;
    allowedHosts: string[];
    allowInsecureWs: boolean;
    answerUrlTimeoutMs: number;
  };
  mediaEdge: { token: string; healthUrl: string };
  storage: {
    bucket: string;
    region: string;
    endpoint: string;
    publicEndpoint: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
    recordingsPrefix: string;
    urlTtlSeconds: number;
  };
  recording: {
    dir: string;
    publicUrl: string;
  };
}

export default (): AppConfig => {
  const env = envSchema.parse(process.env);
  return {
    port: env.PORT,
    logging: { json: env.LOG_JSON },
    signup: {
      enabled: env.SIGNUP_ENABLED,
      rateLimit: env.SIGNUP_RATE_LIMIT,
      rateTtlMs: env.SIGNUP_RATE_TTL_MS,
    },
    db: { url: env.DATABASE_URL },
    ari: {
      url: env.ARI_URL.replace(/\/$/, ""),
      user: env.ARI_USER,
      password: env.ARI_PASSWORD,
      app: env.ARI_APP,
    },
    gateway: {
      sipPublicHost: env.SIP_PUBLIC_HOST,
    },
    retention: {
      callDays: env.CALL_RETENTION_DAYS,
      messageDays: env.MESSAGE_RETENTION_DAYS,
    },
    security: {
      credentialKey: env.WS_CREDENTIAL_KEY,
      allowedHosts: env.WS_ALLOWED_HOSTS.split(",")
        .map((h) =>
          h
            .trim()
            .toLowerCase()
            .replace(/^\[|\]$/g, ""),
        )
        .filter(Boolean),
      allowInsecureWs: env.ALLOW_INSECURE_WS,
      answerUrlTimeoutMs: env.ANSWER_URL_TIMEOUT_MS,
    },
    mediaEdge: {
      token: env.MEDIA_EDGE_TOKEN ?? "",
      healthUrl: env.MEDIA_EDGE_HEALTH_URL ?? "",
    },
    storage: {
      bucket: env.S3_BUCKET,
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT_URL,
      publicEndpoint: env.S3_PUBLIC_URL,
      accessKeyId: env.S3_ACCESS_KEY,
      secretAccessKey: env.S3_SECRET_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      recordingsPrefix: env.S3_RECORDINGS_PREFIX,
      urlTtlSeconds: env.RECORDING_URL_TTL_SECONDS,
    },
    recording: {
      dir: env.ASTERISK_RECORDING_DIR,
      publicUrl: env.API_PUBLIC_URL.replace(/\/$/, ""),
    },
  };
};
