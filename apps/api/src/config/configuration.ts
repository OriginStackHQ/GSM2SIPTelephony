import { envSchema } from "./env.validation.js";

export interface AppConfig {
  port: number;
  apiKey: string;
  webhookSecret: string;
  db: { url: string };
  ari: { url: string; user: string; password: string; app: string };
  gateway: { defaultMatch: string; sipPublicHost: string };
  retention: { callDays: number; messageDays: number };
}

export default (): AppConfig => {
  const env = envSchema.parse(process.env);
  return {
    port: env.PORT,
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
      defaultMatch: env.DEFAULT_GATEWAY_MATCH,
      sipPublicHost: env.SIP_PUBLIC_HOST,
    },
    retention: {
      callDays: env.CALL_RETENTION_DAYS,
      messageDays: env.MESSAGE_RETENTION_DAYS,
    },
  };
};
