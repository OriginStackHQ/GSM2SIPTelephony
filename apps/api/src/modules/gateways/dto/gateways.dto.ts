import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { IP_OR_CIDR_REGEX } from "../../../common/utils/ip.js";

export const createGatewaySchema = z.strictObject({
  name: z.string().max(100),

  /** SIP username the GSM2SIP app registers with, e.g. "1001". */
  sip_user: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/),

  sip_password: z
    .string()
    .min(12, "sip_password must be at least 12 characters")
    .max(80),

  /** Source IP or CIDR of the phone (used to identify its MESSAGE/INVITE). Defaults to DEFAULT_GATEWAY_MATCH. */
  host: z
    .string()
    .regex(IP_OR_CIDR_REGEX, "host must be an IP or CIDR")
    .optional(),
});

export class CreateGatewayDto extends createZodDto(createGatewaySchema) {}

export const updateGatewaySchema = z.strictObject({
  sip_password: z.string().min(12).max(80).optional(),
  /** null clears the override and falls back to DEFAULT_GATEWAY_MATCH. */
  host: z.string().regex(IP_OR_CIDR_REGEX).nullish(),
  enabled: z.boolean().optional(),
});

export class UpdateGatewayDto extends createZodDto(updateGatewaySchema) {}
