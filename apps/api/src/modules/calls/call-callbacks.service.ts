import { Injectable } from "@nestjs/common";
import type { Call } from "@gsm2sip-telephony/database";
import {
  CallbacksService,
  callbackTime,
} from "../callbacks/callbacks.service.js";
import { CallSession } from "./call-sessions.js";

/** Form/query callbacks for call lifecycle transitions. */
@Injectable()
export class CallCallbacksService {
  constructor(private readonly callbacks: CallbacksService) {}

  /** Ring callback: form/query parameters. */
  ring(s: CallSession, call: Call) {
    this.callbacks.notify(
      s.application,
      { url: s.application.ringUrl, method: s.application.ringMethod },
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

  /** Hangup callback: form/query parameters. */
  hangup(s: CallSession, call: Call) {
    this.callbacks.notify(
      s.application,
      { url: s.application.hangupUrl, method: s.application.hangupMethod },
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
      },
      "hangup_url",
    );
  }
}
