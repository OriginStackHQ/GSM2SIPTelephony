import { Injectable } from "@nestjs/common";
import type { Call } from "@gsm2sip-telephony/database";
import {
  CallbacksService,
  callbackTime,
} from "../callbacks/callbacks.service.js";
import {
  hangupCauseName,
  hangupSourceName,
  type HangupSource,
} from "./call-status.js";
import { CallSession } from "./call-sessions.js";

/** Form/query callbacks for call lifecycle transitions. */
@Injectable()
export class CallCallbacksService {
  constructor(private readonly callbacks: CallbacksService) {}

  /** Ring callback (outbound only; inbound calls have no ring URL). */
  ring(s: CallSession, call: Call) {
    this.callbacks.notify(
      s.media.callbackSecret,
      { url: s.media.ringUrl, method: s.media.ringMethod },
      {
        ...this.callbacks.base(
          {
            callUuid: call.uuid,
            fromNumber: call.fromNumber,
            toNumber: call.toNumber,
            direction: call.direction,
            callStatus: call.status,
          },
          "Ring",
        ),
        SessionStart: callbackTime(call.startedAt),
      },
      "ring_url",
    );
  }

  /** Hangup callback: form/query parameters, callback field names. */
  hangup(s: CallSession, call: Call) {
    const duration =
      call.answeredAt && call.endedAt
        ? Math.max(
            0,
            Math.round(
              (call.endedAt.getTime() - call.answeredAt.getTime()) / 1000,
            ),
          )
        : 0;
    this.callbacks.notify(
      s.media.callbackSecret,
      { url: s.media.hangupUrl, method: s.media.hangupMethod },
      {
        ...this.callbacks.base(
          {
            callUuid: call.uuid,
            fromNumber: call.fromNumber,
            toNumber: call.toNumber,
            direction: call.direction,
            callStatus: call.status,
          },
          "Hangup",
        ),
        StartTime: callbackTime(call.startedAt),
        AnswerTime: callbackTime(call.answeredAt),
        EndTime: callbackTime(call.endedAt),
        Duration: duration,
        BillDuration: duration,
        HangupCauseCode: call.hangupCause,
        HangupCauseName: hangupCauseName(call.hangupCause),
        HangupSource: hangupSourceName(
          call.hangupSource as HangupSource | null,
          call.direction,
        ),
      },
      "hangup_url",
    );
  }
}
