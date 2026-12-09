# Calls

Voice calls. Inbound calls are routed by the number's bound application; outbound calls are created with `POST /v1/calls` and carry their own Answer URL. The Answer URL contract is in [../webhooks/answer-url.md](../webhooks/answer-url.md).

## The Call object

```json
{
  "uuid": "c1f0e2a4-…",
  "accountId": "0b8e…",
  "direction": "outbound",
  "fromNumber": "+919876543210",
  "toNumber": "+14155550100",
  "number": "+919876543210",
  "gatewayId": "9d2c…",
  "applicationId": null,
  "status": "ringing",
  "hangupCause": null,
  "hangupSource": null,
  "startedAt": "2026-12-09T10:00:00.000Z",
  "answeredAt": null,
  "endedAt": null
}
```

| Field                                  | Type              | Description                                             |
| -------------------------------------- | ----------------- | ------------------------------------------------------- |
| `uuid`                                 | uuid              | Call id (also `CallUUID` in callbacks).                 |
| `direction`                            | enum              | `inbound` \| `outbound`.                                |
| `fromNumber` / `toNumber`              | string            | `+E.164` party numbers.                                 |
| `number`                               | string            | Your number on this call.                               |
| `gatewayId`                            | uuid \| null      | Gateway used.                                           |
| `applicationId`                        | uuid \| null      | Bound application (null for outbound until a transfer). |
| `status`                               | enum              | See below.                                              |
| `hangupCause`                          | integer \| null   | Q.850 cause code.                                       |
| `hangupSource`                         | enum \| null      | Internal source (see below).                            |
| `startedAt` / `answeredAt` / `endedAt` | timestamp \| null | Call timeline.                                          |

### Statuses

| Status        | Kind     | Meaning                                                    |
| ------------- | -------- | ---------------------------------------------------------- |
| `queued`      | live     | Created, not yet dialing.                                  |
| `ringing`     | live     | Alerting the GSM leg or waiting for the app leg.           |
| `in-progress` | live     | The remote party answered and the application is attached. |
| `completed`   | terminal | Answered and ended normally.                               |
| `busy`        | terminal | GSM leg busy.                                              |
| `no-answer`   | terminal | Timeout / no answer.                                       |
| `failed`      | terminal | Routing, application or control failure.                   |
| `canceled`    | terminal | Hung up before answer (caller or API).                     |

`hangupSource` is one of `gsm`, `app`, `api`, `timeout`, `unrouted`, `control`, `answer_url`. Callbacks translate it to Plivo's `HangupSource` (`Caller`, `Callee`, `GSM2SIP`, `API Request`, `Answer XML`, `Error`).

## Create an outbound call

`POST /v1/calls` → `201`

| Field                        | Required | Description                                                                                                             |
| ---------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `fromNumber`                 | yes      | Your `+E.164` number (must be bound to an enabled gateway).                                                             |
| `toNumber`                   | yes      | Destination `+E.164`.                                                                                                   |
| `answerUrl`                  | yes      | Where the application leg's Answer URL request goes for this call.                                                      |
| `answerMethod`               | no       | `POST` (default) \| `GET`.                                                                                              |
| `ringUrl` / `ringMethod`     | no       | Ring callback (outbound only).                                                                                          |
| `hangupUrl` / `hangupMethod` | no       | Hangup callback; defaults to `answerUrl`.                                                                               |
| `extraHeaders`               | no       | `key1=value1,key2=value2`, max 512 chars, forwarded to the Answer URL as query params and to the bot's media WebSocket. |

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" -X POST http://localhost:3080/v1/calls \
  -H 'Content-Type: application/json' \
  -d '{"fromNumber":"+919876543210","toNumber":"+14155550100","answerUrl":"https://bot.example.com/answer"}'
```

Returns the Call object (`status: "ringing"` once Asterisk accepts the originate).

**Errors:** `404` number not found · `409` number/gateway disabled or number already in a call · `502` originate failed · `503` API shutting down.

## List calls

`GET /v1/calls?status=&limit=&offset=`

`status` is any call status or `live` (only `queued`/`ringing`/`in-progress`). Returns a [paginated envelope](../conventions/pagination.md), newest first.

## Get a call

| Path                               | Returns           | `404` when             |
| ---------------------------------- | ----------------- | ---------------------- |
| `GET /v1/calls/{uuid}`             | The finalized CDR | The call is still live |
| `GET /v1/calls/{uuid}?status=live` | The live call     | The call is terminal   |

## Transfer a call

`POST /v1/calls/{uuid}` → `200` with the Call object.

```json
{ "applicationId": "88bb…" }
```

Swaps the application leg for the target application's Answer URL while keeping the GSM leg and bridge. The target must be enabled. `409` if the call is not live/bridged or a transfer is pending; `400` if the target is disabled; `502` if the target cannot be reached (the current application stays).

## Record a call

`POST /v1/calls/{uuid}/record` → `200` (the call must be answered and bridged)

```json
{
  "timeLimit": 60,
  "fileFormat": "wav",
  "callbackUrl": "https://bot.example.com/recording",
  "callbackMethod": "POST",
  "recordChannelType": "mono"
}
```

All fields optional. `timeLimit` 1–14400 seconds (default 60), `fileFormat` `wav` only, `recordChannelType` `mono` only.

```json
{
  "api_id": "…",
  "message": "call recording started",
  "recording_id": "…",
  "url": "/v1/recordings/{recording_id}/stream"
}
```

`DELETE /v1/calls/{uuid}/record` → `204` stops every live recording of the call.

**Errors:** `409` call not live or not bridged · `503` recording storage not configured.

## Hang up a call

`DELETE /v1/calls/{uuid}` → `204`. Finalizes the call with cause `16`. `409` if the call is not live.

## Related

- Callbacks: [Ring and Hangup](../webhooks/call-events.md), [Answer URL](../webhooks/answer-url.md), [Stream status](../webhooks/stream-status.md)
- Recordings: [recordings.md](recordings.md)
