import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { e164 } from "../../../common/utils/e164.js";
import { isValidTargetUri, TARGET_URI_HINT } from "../target-uri.js";

/** Webhook payloads carry numbers and message bodies, so plaintext delivery is refused. */
const httpsUrl = z
  .url()
  .refine((u) => u.startsWith("https://"), "webhook_url must use https://");

/** target_uri must match the application's target_type. */
export const createApplicationSchema = z
  .strictObject({
    name: z.string().max(100),

    target_type: z.enum(["websocket", "sip"]),

    /**
     * websocket: a [section] of asterisk/conf/websocket_client.conf (e.g. "pipecat").
     * sip: a PJSIP dial string (e.g. "PJSIP/2000" or "PJSIP/+15550100@trunk").
     */
    target_uri: z.string(),

    webhook_url: httpsUrl.optional(),

    /**
     * Plivo-compatible bot context headers, e.g. "agentType=sales,language=es".
     * Passed to the application leg unchanged.
     */
    extra_headers: z.string().max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (!isValidTargetUri(v.target_type, v.target_uri))
      ctx.addIssue({
        code: "custom",
        path: ["target_uri"],
        message: TARGET_URI_HINT[v.target_type],
      });
  });

export class CreateApplicationDto extends createZodDto(
  createApplicationSchema,
) {}

export const updateApplicationSchema = z.strictObject({
  name: z.string().max(100).optional(),
  target_uri: z.string().max(500).optional(),
  webhook_url: httpsUrl.nullish(),
  extra_headers: z.string().max(1000).nullish(),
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
