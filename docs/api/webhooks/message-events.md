# Message events

Sent to the message's `messageUrl` when set at send time, otherwise the application's `messageUrl`, for every SMS event. Form-encoded on POST or query params on GET, signed per [signatures.md](signatures.md), with `X-GSM-Event: <event>`.

## Fields

```
From=+E164
To=+E164
MessageUUID=<message uuid>
Type=sms
Direction=inbound|outbound
Event=message.received|message.initiated|…
Status=received|queued|sent|submitted|delivered|undelivered|failed
Text=<body>            # inbound only
Units=<parts>          # outbound only; 1 before a report arrives
ErrorReason=<reason>   # failures only
```

## Events and status

| Event                 | Status        | When                                                              |
| --------------------- | ------------- | ----------------------------------------------------------------- |
| `message.received`    | `received`    | Inbound SMS stored from the gateway.                              |
| `message.initiated`   | `queued`      | Outbound SMS row created (`POST /v1/messages`).                   |
| `message.sent`        | `sent`        | Handed to Asterisk. The stored row stays `queued` until a report. |
| `message.submitted`   | `submitted`   | Gateway report: submitted to the SMSC.                            |
| `message.delivered`   | `delivered`   | Gateway report: delivered.                                        |
| `message.undelivered` | `undelivered` | Gateway report: not delivered.                                    |
| `message.failed`      | `failed`      | Gateway report, send error, or the stale-queue sweep.             |

Example:

```
From=+919876543210
To=+14155550100
MessageUUID=4d1a…
Type=sms
Direction=outbound
Event=message.delivered
Status=delivered
Units=1

```

## Notes

- `MessageUUID` is the message's `uuid`. Inbound retries reuse the gateway's `X-SMS-Id`, so a duplicate MESSAGE cannot create a second callback.
- Reports never move a status backwards; late reports are ignored.
- Delivery: fire-and-forget, 5 s timeout, up to 3 attempts. Respond `2xx`; the body is ignored.
