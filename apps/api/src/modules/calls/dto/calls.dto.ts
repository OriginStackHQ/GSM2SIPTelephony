import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";

export const createCallSchema = z.strictObject({
  /** The number (+E.164) to dial out through. */
  fromNumber: e164,
  /** Destination number (+E.164). */
  toNumber: e164,
  applicationId: z.uuid(),

  /**
   * Optional per-call override of the application's bot context, in Plivo's
   * `key1=value1,key2=value2` format. Applies only to this call.
   */
  extraHeaders: z.string().max(1000).optional(),
});

export class CreateCallDto extends createZodDto(createCallSchema) {}

export const callActionSchema = z
  .strictObject({
    action: z.enum(["hangup", "transfer"]),

    /** Required for "transfer": the application that takes over the live call. */
    applicationId: z.uuid().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === "transfer" && !v.applicationId)
      ctx.addIssue({
        code: "custom",
        path: ["applicationId"],
        message: "applicationId is required for transfer",
      });
  });

export class CallActionDto extends createZodDto(callActionSchema) {}
