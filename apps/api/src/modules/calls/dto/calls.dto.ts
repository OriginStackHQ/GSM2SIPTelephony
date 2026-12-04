import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";
import { answerUrlProblem, urlPolicy } from "../../applications/answer-url.js";
import { extraHeadersProblem } from "../extra-headers.js";

const callbackMethod = z.enum(["POST", "GET"]);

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

/**
 * Outbound call media: the caller supplies the answer
 * URL and the ring/hangup URLs. There is no application id or target type; the
 * service signs callbacks with the authenticated account's secret.
 */
export const createCallSchema = z
  .strictObject({
    fromNumber: e164,
    toNumber: e164,

    answerUrl: z.string().max(500),
    answerMethod: callbackMethod.optional(),
    ringUrl: httpUrl.optional(),
    ringMethod: callbackMethod.optional(),
    hangupUrl: httpUrl.optional(),
    hangupMethod: callbackMethod.optional(),

    /**
     * Optional per-call `extraHeaders`, in `key1=value1,key2=value2` format. Applies
     * only to this call.
     */
    extraHeaders: z.string().max(512).optional(),
  })
  .superRefine((v, ctx) => {
    const uri = answerUrlProblem(v.answerUrl, urlPolicy());
    if (uri)
      ctx.addIssue({ code: "custom", path: ["answerUrl"], message: uri });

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

export class CreateCallDto extends createZodDto(createCallSchema) {}

/** Transfer targets an application; the call itself has no application id. */
export const transferCallSchema = z.strictObject({
  applicationId: z.uuid(),
});

export class TransferCallDto extends createZodDto(transferCallSchema) {}
