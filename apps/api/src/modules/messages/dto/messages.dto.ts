import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";
import { urlPolicy } from "../../applications/answer-url.js";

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

export const sendMessageSchema = z.strictObject({
  /** The number (+E.164) to send from. */
  fromNumber: e164,
  toNumber: e164,
  /** Up to ~10 concatenated parts. */
  text: z.string().min(1).max(1600),
  /** The application that owns this send; it must be authorised for `fromNumber`. */
  applicationId: z.uuid(),
  /** Optional per-message callback; defaults to the application's `messageUrl`. */
  messageUrl: httpUrl.optional(),
  messageMethod: callbackMethod.optional(),
});

export class SendMessageDto extends createZodDto(sendMessageSchema) {}
