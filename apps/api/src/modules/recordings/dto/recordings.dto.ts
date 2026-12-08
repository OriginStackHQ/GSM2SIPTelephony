import { z } from "zod";
import { createZodDto } from "nestjs-zod";

/** Absolute URL check: `new URL()` is the only reliable shape test. */
const callbackUrl = z
  .string()
  .max(500)
  .refine((u) => {
    try {
      new URL(u);
      return true;
    } catch {
      return false;
    }
  }, "must be a valid URL");

/**
 * Record a live call. Mirrors Plivo's Record-a-Call arguments in camelCase
 * (this API's DTO convention); responses and callbacks are Plivo-shaped.
 */
export const startRecordingSchema = z.strictObject({
  /** Max recording length in seconds (Plivo default 60). */
  timeLimit: z.coerce.number().int().min(1).max(14_400).optional(),
  /** Stored format. Asterisk records WAV and the file is kept as WAV. */
  fileFormat: z.enum(["wav"]).optional(),
  /** Notified when the recording file is ready. */
  callbackUrl: callbackUrl.optional(),
  callbackMethod: z.enum(["POST", "GET"]).optional(),
  /** Only `mono` is supported for now (a mixing bridge yields one stream). */
  recordChannelType: z.enum(["mono", "stereo"]).optional(),
});

export class StartRecordingDto extends createZodDto(startRecordingSchema) {}

/**
 * Plivo-style list filters (snake_case to match the Recording resource).
 * `limit`/`offset` are parsed by the controller with `ParseIntPipe`, like the
 * other list endpoints, and clamped in the service.
 */
export const listRecordingsSchema = z.object({
  call_uuid: z.uuid().optional(),
  from_number: z.string().max(40).optional(),
  to_number: z.string().max(40).optional(),
});

export class ListRecordingsQueryDto extends createZodDto(
  listRecordingsSchema,
) {}
