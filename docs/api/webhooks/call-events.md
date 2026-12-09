# Call events: Ring and Hangup

Form-encoded (POST) or query-string (GET) callbacks, signed as described in [signatures.md](signatures.md). Timestamps are UTC `YYYY-MM-DD HH:MM:SS`.

## Ring

Sent to `ringUrl` for **outbound** calls only, once the call starts alerting. Inbound calls have no ring URL.

```
From=+E164
To=+E164
RequestUUID=<call uuid>
CallUUID=<call uuid>
Direction=outbound
Event=Ring
CallStatus=ringing
SessionStart=2026-12-09 10:00:00
```

## Hangup

Sent to `hangupUrl` (defaults to `answerUrl`) when the call reaches a terminal state.

```
From=+E164
To=+E164
RequestUUID=<call uuid>
CallUUID=<call uuid>
Direction=inbound|outbound
Event=Hangup
CallStatus=completed|busy|no-answer|failed|canceled
StartTime=2026-12-09 10:00:00
AnswerTime=2026-12-09 10:00:10      # omitted when never answered
EndTime=2026-12-09 10:00:57
Duration=47                        # talk time in seconds, 0 if unanswered
BillDuration=47                    # same value
HangupCauseCode=16                 # Q.850, always set
HangupCauseName=NORMAL_CLEARING
HangupSource=Callee
```

### HangupSource

| Value         | Meaning                                               |
| ------------- | ----------------------------------------------------- |
| `Caller`      | Inbound caller hung up.                               |
| `Callee`      | The human on the GSM leg of an outbound call hung up. |
| `GSM2SIP`     | Platform/app-initiated hangup or timeout.             |
| `API Request` | Hung up via `DELETE /v1/calls/{uuid}`.                |
| `Answer XML`  | The Answer URL failed or instructed the end.          |
| `Error`       | Routing/control failure.                              |
| `Unknown`     | Source not recorded.                                  |

### Delivery

Up to 3 attempts, 5 s timeout, 1 s → 4 s backoff. `4xx` (except `408`/`429`) is not retried. Respond `2xx`; the body is ignored.
