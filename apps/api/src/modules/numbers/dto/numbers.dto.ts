import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";

export const createNumberSchema = z.strictObject({
  msisdn: e164,
  gateway_id: z.uuid(),
  application_id: z.uuid().optional(),
});

export class CreateNumberDto extends createZodDto(createNumberSchema) {}

export const updateNumberSchema = z.strictObject({
  /** null unbinds. Applies to the NEXT call; calls in progress keep their application. */
  application_id: z.uuid().nullish(),
  enabled: z.boolean().optional(),
});

export class UpdateNumberDto extends createZodDto(updateNumberSchema) {}
