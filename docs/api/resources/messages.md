# Messages

SMS sent and received through the gateway. Outbound sends require an application that is authorised for the sending number; inbound and delivery events arrive from the gateway.

## The Message object

```json
{
  "uuid": "4d1a…",
  "accountId": "0b8e…",
  "direction": "outbound",
  "fromNumber": "+919876543210",
  "toNumber": "+14155550100",
  "body": "hi",
  "status": "queued",
  "parts": 1,
  "encoding": "GSM7",
  "smsc": null,
  "smscStatus": null,
  "reportedAt": null,
  "error": null,
  "gatewayId": "9d2c…",
  "applicationId": "77aa…",
  "messageUrl": null,
  "messageMethod": null,
  "createdAt": "2026-12-09T10:00:00.000Z",
  "updatedAt": "2026-12-09T10:00:00.000Z"
}
```

| Field                 | Type              | Description                                                                     |
| --------------------- | ----------------- | ------------------------------------------------------------------------------- |
| `uuid`                | uuid              | Message id (`MessageUUID` in callbacks; inbound uses the gateway's `X-SMS-Id`). |
| `direction`           | enum              | `inbound` \| `outbound`.                                                        |
| `body`                | string            | Message text.                                                                   |
| `status`              | enum              | `queued`, `submitted`, `delivered`, `undelivered`, `failed`, `received`.        |
| `parts`               | integer \| null   | Concatenated SMS parts.                                                         |
| `encoding`            | enum              | `GSM7`, `UCS2`, `8BIT`, `UNKNOWN`.                                              |
| `smsc` / `smscStatus` | string \| null    | Service centre and raw status from the delivery report.                         |
| `reportedAt`          | timestamp \| null | Report timestamp.                                                               |
| `error`               | string \| null    | Failure reason.                                                                 |
| `messageUrl`          | string \| null    | Per-message callback override; null falls back to the application's.            |
| `messageMethod`       | enum \| null      | `POST` \| `GET` for `messageUrl`.                                                |

`parts`/`encoding` are measured locally at send time using Android's GSM-7/UCS-2 rules.

## Send an SMS

`POST /v1/messages` → `202` with the Message object.

```json
{
  "fromNumber": "+919876543210",
  "toNumber": "+14155550100",
  "text": "hi there",
  "applicationId": "77aa…",
  "messageUrl": "https://bot.example.com/sms",
  "messageMethod": "POST"
}
```

| Field           | Required | Description                                                         |
| --------------- | -------- | ------------------------------------------------------------------- |
| `fromNumber`    | yes      | Your enabled number on an enabled gateway.                          |
| `toNumber`      | yes      | Destination `+E.164`.                                               |
| `text`          | yes      | 1–1600 characters.                                                  |
| `applicationId` | yes      | Must own the send: bound to the number or routed `outbound`/`both`. |
| `messageUrl`    | no       | Overrides the application's `messageUrl` for this message's callbacks (including later delivery reports). |
| `messageMethod` | no       | `POST` (default) \| `GET` for `messageUrl`.                          |

**Errors:** `404` number not found · `400` number/gateway disabled or application disabled · `403` application not authorised for the number · `502` Asterisk could not hand off the message.

## List messages

`GET /v1/messages?direction=&limit=&offset=`

`direction` is `inbound` or `outbound`. Returns a [paginated envelope](../conventions/pagination.md), newest first.

## Get a message

`GET /v1/messages/{uuid}` → Message object (`404` if not yours).

## Status flow

Outbound: `queued` → `submitted` → `delivered` / `undelivered` / `failed`. Status never moves backwards; late or duplicate reports are ignored. A queued message with no report after 25 hours is marked `failed` ("no report from gateway").

Inbound: `received`.

## Callbacks

Every status change can be delivered to the message's `messageUrl` (set at send time) or, when unset, the application's `messageUrl` as a Plivo-style callback; see [message-events.md](../webhooks/message-events.md).
