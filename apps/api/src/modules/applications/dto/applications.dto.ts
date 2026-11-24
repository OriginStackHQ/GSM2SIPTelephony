import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";
import { extraHeadersProblem } from "../../calls/extra-headers.js";
import { contentTypeProblem } from "../content-type.js";
import { answerUrlProblem, type UrlPolicy } from "../answer-url.js";

/**
 * The DTO schema is built at module load, before ConfigService exists. The
 * service sets the validated policy at startup; the default is production-safe.
 */
let allowInsecure = false;
export function setUrlPolicy(policy: UrlPolicy): void {
  allowInsecure = Boolean(policy.allowInsecure);
}
const urlPolicy = (): UrlPolicy => ({ allowInsecure });

/** `new URL()` is the only reliable shape check: `https://[` passes startsWith. */
const isAbsoluteUrl = (u: string): boolean => {
  try {
    new URL(u);
    return true;
  } catch {
    return false;
  }
};

const httpUrl = z
  .string()
  .max(500)
  .refine(isAbsoluteUrl, "must be a valid URL")
  .refine(
    (u) =>
      u.startsWith("https://") ||
      (urlPolicy().allowInsecure && u.startsWith("http://")),
    "must use https://",
  );

const statusCallbackMethod = z.enum(["POST", "GET"]);

const sharedFields = {
  /** websocket: the per-application Answer URL; sip: the PJSIP dial string. */
  answerUrl: z.string().max(500),
  answerMethod: statusCallbackMethod.optional(),
  // Encrypted at rest as `v1:iv:tag:ciphertext`; the column is varchar(256),
  // so 128 plaintext characters is the safe maximum.
  callbackSecret: z.string().min(32).max(128),
  contentType: z.string().max(64).optional(),
  bidirectional: z.boolean().optional(),
  keepCallAlive: z.boolean().optional(),
  statusCallbackUrl: httpUrl.optional(),
  statusCallbackMethod: statusCallbackMethod.optional(),
  ringUrl: httpUrl.optional(),
  ringMethod: statusCallbackMethod.optional(),
  hangupUrl: httpUrl.optional(),
  hangupMethod: statusCallbackMethod.optional(),
  messageUrl: httpUrl.optional(),
  messageMethod: statusCallbackMethod.optional(),
  extraHeaders: z.string().max(1000).optional(),
} as const;

type Combination = {
  targetType: "websocket" | "sip";
  answerUrl: string;
  contentType?: string | null;
  extraHeaders?: string | null;
};

function combinationProblem(v: Combination): {
  path: string;
  message: string;
} | null {
  const uri = answerUrlProblem(v.targetType, v.answerUrl, urlPolicy());
  if (uri) return { path: "answerUrl", message: uri };
  if (v.extraHeaders) {
    const h = extraHeadersProblem(v.extraHeaders);
    if (h) return { path: "extraHeaders", message: h };
  }
  if (v.targetType === "websocket") {
    const ct = contentTypeProblem(v.contentType);
    if (ct) return { path: "contentType", message: ct };
  }
  return null;
}

export const createApplicationSchema = z
  .strictObject({
    name: z.string().max(100),
    targetType: z.enum(["websocket", "sip"]),
    ...sharedFields,
    webhookUrl: httpUrl.optional(),
  })
  .superRefine((v, ctx) => {
    const problem = combinationProblem(v);
    if (problem)
      ctx.addIssue({
        code: "custom",
        path: [problem.path],
        message: problem.message,
      });
  });

export class CreateApplicationDto extends createZodDto(
  createApplicationSchema,
) {}

export const updateApplicationSchema = z
  .strictObject({
    name: z.string().max(100).optional(),
    answerUrl: z.string().max(500).optional(),
    answerMethod: statusCallbackMethod.nullish(),
    // Optional on update (keep the current secret), but never clearable.
    callbackSecret: z.string().min(32).max(128).optional(),
    contentType: z.string().max(64).nullish(),
    bidirectional: z.boolean().optional(),
    keepCallAlive: z.boolean().optional(),
    statusCallbackUrl: httpUrl.nullish(),
    statusCallbackMethod: statusCallbackMethod.nullish(),
    ringUrl: httpUrl.nullish(),
    ringMethod: statusCallbackMethod.nullish(),
    hangupUrl: httpUrl.nullish(),
    hangupMethod: statusCallbackMethod.nullish(),
    messageUrl: httpUrl.nullish(),
    messageMethod: statusCallbackMethod.nullish(),
    webhookUrl: httpUrl.nullish(),
    extraHeaders: z.string().max(1000).nullish(),
    enabled: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.extraHeaders) {
      const problem = extraHeadersProblem(v.extraHeaders);
      if (problem)
        ctx.addIssue({
          code: "custom",
          path: ["extraHeaders"],
          message: problem,
        });
    }
  });

export class UpdateApplicationDto extends createZodDto(
  updateApplicationSchema,
) {}

export const addRouteSchema = z.strictObject({
  msisdn: e164,
  direction: z.enum(["inbound", "outbound", "both"]),
});

export class AddRouteDto extends createZodDto(addRouteSchema) {}
