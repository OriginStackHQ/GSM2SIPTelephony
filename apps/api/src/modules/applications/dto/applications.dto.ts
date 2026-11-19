import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";
import { isValidTargetUri, TARGET_URI_HINT } from "../target-uri.js";

/** Webhook payloads carry numbers and message bodies, so plaintext delivery is refused. */
const httpsUrl = z
  .url()
  .refine((u) => u.startsWith("https://"), "webhookUrl must use https://");

/** targetUri must match the application's targetType. */
export const createApplicationSchema = z
  .strictObject({
    name: z.string().max(100),

    targetType: z.enum(["websocket", "sip"]),

    /**
     * websocket: a [section] of asterisk/conf/websocket_client.conf (e.g. "pipecat").
     * sip: a PJSIP dial string (e.g. "PJSIP/2000" or "PJSIP/+15550100@trunk").
     */
    targetUri: z.string(),

    webhookUrl: httpsUrl.optional(),

    /**
     * Plivo-compatible bot context headers, e.g. "customerId=12345,language=es".
     * Passed to the application leg unchanged.
     */
    extraHeaders: z.string().max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (!isValidTargetUri(v.targetType, v.targetUri))
      ctx.addIssue({
        code: "custom",
        path: ["targetUri"],
        message: TARGET_URI_HINT[v.targetType],
      });
  });

export class CreateApplicationDto extends createZodDto(
  createApplicationSchema,
) {}

export const updateApplicationSchema = z.strictObject({
  name: z.string().max(100).optional(),
  targetUri: z.string().max(500).optional(),
  webhookUrl: httpsUrl.nullish(),
  extraHeaders: z.string().max(1000).nullish(),
  enabled: z.boolean().optional(),
});

export class UpdateApplicationDto extends createZodDto(
  updateApplicationSchema,
) {}

export const addRouteSchema = z.strictObject({
  msisdn: e164,
  direction: z.enum(["inbound", "outbound", "both"]),
});

export class AddRouteDto extends createZodDto(addRouteSchema) {}
