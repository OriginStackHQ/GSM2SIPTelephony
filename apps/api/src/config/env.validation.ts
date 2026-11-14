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

    DATABASE_URL: z
      .url()
      .refine(
        (v) => /^postgres(ql)?:\/\//.test(v),
        "must be a postgresql:// URL",
      ),

    API_KEY: z.string().min(16),
    WEBHOOK_SECRET: z.string().default(""),

    ARI_URL: z.url().default("http://localhost:8088"),
    ARI_USER: z.string().default("control"),
    ARI_PASSWORD: z.string().default(""),
    ARI_APP: z.string().default("gsm2sip"),

    DEFAULT_GATEWAY_MATCH: z.string().default(""),
    SIP_PUBLIC_HOST: z.string().default("127.0.0.1"),

    CALL_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
    MESSAGE_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") return;
    if (!env.WEBHOOK_SECRET)
      ctx.addIssue({
        code: "custom",
        path: ["WEBHOOK_SECRET"],
        message: "WEBHOOK_SECRET is required in production",
      });
    if (!env.ARI_PASSWORD)
      ctx.addIssue({
        code: "custom",
        path: ["ARI_PASSWORD"],
        message: "ARI_PASSWORD is required in production",
      });
  });

export type Env = z.infer<typeof envSchema>;
