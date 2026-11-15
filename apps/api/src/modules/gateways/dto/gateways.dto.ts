import { z } from "zod";
import { createZodDto } from "nestjs-zod";

export const createGatewaySchema = z.strictObject({
  name: z.string().max(100),

  /** SIP username the GSM2SIP app registers with, e.g. "1001". */
  sipUser: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/),

  sipPassword: z
    .string()
    .min(12, "sipPassword must be at least 12 characters")
    .max(80),
});

export class CreateGatewayDto extends createZodDto(createGatewaySchema) {}

export const updateGatewaySchema = z.strictObject({
  sipPassword: z.string().min(12).max(80).optional(),
  enabled: z.boolean().optional(),
});

export class UpdateGatewayDto extends createZodDto(updateGatewaySchema) {}
