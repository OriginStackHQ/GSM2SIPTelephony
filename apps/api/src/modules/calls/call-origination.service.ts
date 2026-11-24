import { Injectable } from "@nestjs/common";
import { AriClient } from "../ari/ari.client.js";
import { MediaGrantsService } from "../media-grants/media-grants.service.js";
import { AnswerUrlService } from "./answer-url.service.js";
import { CallSession } from "./call-sessions.js";
import { buildAppDial } from "./dial-string.js";

export const APP_LEG_TIMEOUT_S = 30;

/** Originates the application leg (WebSocket or SIP) for a call session. */
@Injectable()
export class CallOriginationService {
  constructor(
    private readonly ari: AriClient,
    private readonly answerUrls: AnswerUrlService,
    private readonly grants: MediaGrantsService,
  ) {}

  /** Originate the application leg of a session. Throws if ARI refuses. */
  async originateAppLeg(
    s: CallSession,
    channelId: string,
    args: string,
    application = s.application,
    extraHeaders: string | null = s.extraHeaders,
    leg: "initial" | "transfer" = "initial",
  ) {
    let grantId: string | undefined;
    let codec: "ulaw" | undefined;
    let effectiveHeaders = extraHeaders;
    if (application.targetType === "websocket") {
      const resolved = await this.answerUrls.resolve(application, {
        callUuid: s.callUuid,
        fromNumber: s.fromNumber,
        toNumber: s.toNumber,
        direction: s.direction,
        callStatus:
          s.direction === "inbound" && !s.answered ? "ringing" : "in-progress",
        leg,
        extraHeaders,
        previousApplicationId:
          leg === "transfer" ? s.application.id : undefined,
      });
      effectiveHeaders = resolved.extraHeaders;
      codec = resolved.codec;
      const grant = await this.grants.create({
        callUuid: s.callUuid,
        applicationId: application.id,
        codec: resolved.codec,
        uri: resolved.uri,
        extraHeaders: resolved.extraHeaders,
        contentType: resolved.contentType,
        bidirectional: resolved.bidirectional,
        keepCallAlive: resolved.keepCallAlive,
        statusCallbackUrl: resolved.statusCallbackUrl,
        statusCallbackMethod: resolved.statusCallbackMethod,
        statusCallbackSecret: resolved.statusCallbackSecret,
      });
      grantId = grant.id;
    }
    await this.ari.originate({
      endpoint: buildAppDial(application, {
        callUuid: s.callUuid,
        toNumber: s.toNumber,
        fromNumber: s.fromNumber,
        direction: s.direction,
        gatewayEndpoint: s.gateway.sipUser,
        extraHeaders: effectiveHeaders,
        grantId,
        codec,
      }),
      app: this.ari.app,
      appArgs: args,
      callerId: s.direction === "inbound" ? s.fromNumber : s.toNumber,
      timeout: APP_LEG_TIMEOUT_S,
      channelId,
    });
  }
}
