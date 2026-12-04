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
  };
};
