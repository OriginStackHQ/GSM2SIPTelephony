import { envSchema } from "./env.validation.js";

export interface AppConfig {
  port: number;
  logging: { json: boolean };
  apiKey: string;
  webhookSecret: string;
  db: { url: string };
  ari: { url: string; user: string; password: string; app: string };
  gateway: { sipPublicHost: string };
  retention: {
    callDays: number;
    messageDays: number;
    outboxInboxDays: number;
    outboxDeadLetterDays: number;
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
    apiKey: env.API_KEY,
    webhookSecret: env.WEBHOOK_SECRET,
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
      outboxInboxDays: env.OUTBOX_INBOX_RETENTION_DAYS,
      outboxDeadLetterDays: env.OUTBOX_DEAD_LETTER_RETENTION_DAYS,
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
