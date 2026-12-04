import { Injectable } from "@nestjs/common";
import { AriClient } from "../ari/ari.client.js";
import { MediaGrantsService } from "../media-grants/media-grants.service.js";
import { AnswerUrlService } from "./answer-url.service.js";
import { CallSession } from "./call-sessions.js";
import { buildAppDial } from "./dial-string.js";

export const APP_LEG_TIMEOUT_S = 30;

/** Originates the application leg (WebSocket media) for a call session. */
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
    media = s.media,
    extraHeaders: string | null = s.extraHeaders,
  ) {
    const resolved = await this.answerUrls.resolve(media, {
      callUuid: s.callUuid,
      fromNumber: s.fromNumber,
      toNumber: s.toNumber,
      direction: s.direction,
      callStatus:
        s.direction === "inbound" && !s.answered ? "ringing" : "in-progress",
      extraHeaders,
    });
    const grant = await this.grants.create({
      accountId: s.gateway.accountId,
      callUuid: s.callUuid,
      applicationId: media.id,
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
    await this.ari.originate({
      endpoint: buildAppDial({
        callUuid: s.callUuid,
        toNumber: s.toNumber,
        fromNumber: s.fromNumber,
        direction: s.direction,
        gatewayEndpoint: s.gateway.sipUser,
        extraHeaders: resolved.extraHeaders,
        grantId: grant.id,
        codec: resolved.codec,
      }),
      app: this.ari.app,
      appArgs: args,
      callerId: s.direction === "inbound" ? s.fromNumber : s.toNumber,
      timeout: APP_LEG_TIMEOUT_S,
      channelId,
    });
  }
}
