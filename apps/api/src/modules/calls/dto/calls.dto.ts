import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";
import { extraHeadersProblem } from "../extra-headers.js";

export const createCallSchema = z
  .strictObject({
    /** The number (+E.164) to dial out through. */
    fromNumber: e164,
    /** Destination number (+E.164). */
    toNumber: e164,
    applicationId: z.uuid(),

    /**
     * Optional per-call override of the application's context, in
     * `key1=value1,key2=value2` format. Applies only to this call.
     */
    extraHeaders: z.string().max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.extraHeaders) return;
    const problem = extraHeadersProblem(v.extraHeaders);
    if (problem)
      ctx.addIssue({
        code: "custom",
        path: ["extraHeaders"],
        message: problem,
      });
  });

export class CreateCallDto extends createZodDto(createCallSchema) {}

export const transferCallSchema = z.strictObject({
  /** The application that takes over the live call. */
  applicationId: z.uuid(),
});

export class TransferCallDto extends createZodDto(transferCallSchema) {}
