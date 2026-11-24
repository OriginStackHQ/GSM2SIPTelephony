import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";

export const sendMessageSchema = z.strictObject({
  /** The number (+E.164) to send from. */
  fromNumber: e164,
  toNumber: e164,
  /** Up to ~10 concatenated parts. */
  text: z.string().min(1).max(1600),
  /** The application that owns this send; it must be authorised for `fromNumber`. */
  applicationId: z.uuid(),
});

export class SendMessageDto extends createZodDto(sendMessageSchema) {}
