import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";
import { answerUrlProblem, urlPolicy } from "../answer-url.js";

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

const callbackMethod = z.enum(["POST", "GET"]);

/**
 * Voice application. The Answer URL is the only required
 * webhook; the Hangup URL defaults to it. There is no target type, per-app
 * secret, or stream configuration: the Answer URL response decides the media.
 */
export const createApplicationSchema = z
  .strictObject({
    name: z.string().max(100),
    answerUrl: z.string().max(500),
    answerMethod: callbackMethod.optional(),
    fallbackAnswerUrl: httpUrl.optional(),
    fallbackMethod: callbackMethod.optional(),
    hangupUrl: httpUrl.optional(),
    hangupMethod: callbackMethod.optional(),
    messageUrl: httpUrl.optional(),
    messageMethod: callbackMethod.optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    const uri = answerUrlProblem(v.answerUrl, urlPolicy());
    if (uri)
      ctx.addIssue({ code: "custom", path: ["answerUrl"], message: uri });
  });

export class CreateApplicationDto extends createZodDto(
  createApplicationSchema,
) {}

export const updateApplicationSchema = z
  .strictObject({
    name: z.string().max(100).optional(),
    answerUrl: z.string().max(500).optional(),
    answerMethod: callbackMethod.nullish(),
    fallbackAnswerUrl: httpUrl.nullish(),
    fallbackMethod: callbackMethod.nullish(),
    hangupUrl: httpUrl.nullish(),
    hangupMethod: callbackMethod.nullish(),
    messageUrl: httpUrl.nullish(),
    messageMethod: callbackMethod.nullish(),
    enabled: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.answerUrl === undefined) return;
    const uri = answerUrlProblem(v.answerUrl, urlPolicy());
    if (uri)
      ctx.addIssue({ code: "custom", path: ["answerUrl"], message: uri });
  });

export class UpdateApplicationDto extends createZodDto(
  updateApplicationSchema,
) {}

export const addRouteSchema = z.strictObject({
  msisdn: e164,
  direction: z.enum(["inbound", "outbound", "both"]),
});

export class AddRouteDto extends createZodDto(addRouteSchema) {}
