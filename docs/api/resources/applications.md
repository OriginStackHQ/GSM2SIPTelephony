# Applications

An application describes your webhook endpoints for voice and SMS. There is no target type or per-application secret: the Answer URL response decides the media, and callbacks are signed with your account's callback secret.

## The Application object

```json
{
  "id": "77aa…",
  "accountId": "0b8e…",
  "name": "sales-bot",
  "answerUrl": "https://bot.example.com/answer",
  "answerMethod": "POST",
  "fallbackAnswerUrl": null,
  "fallbackMethod": "POST",
  "hangupUrl": "https://bot.example.com/answer",
  "hangupMethod": "POST",
  "messageUrl": null,
  "messageMethod": "POST",
  "enabled": true,
  "createdAt": "2026-12-01T09:00:00.000Z",
  "updatedAt": "2026-12-09T10:00:00.000Z"
}
```

| Field               | Type            | Description                                                                |
| ------------------- | --------------- | -------------------------------------------------------------------------- |
| `answerUrl`         | string          | Required. Called for each application leg.                                 |
| `answerMethod`      | `POST` \| `GET` | Default `POST`.                                                            |
| `fallbackAnswerUrl` | string \| null  | Used when the Answer URL is unreachable, times out or returns invalid XML. |
| `fallbackMethod`    | `POST` \| `GET` | Default `POST`.                                                            |
| `hangupUrl`         | string \| null  | Defaults to `answerUrl`.                                                   |
| `hangupMethod`      | `POST` \| `GET` | Default `POST`.                                                            |
| `messageUrl`        | string \| null  | Inbound SMS and outbound delivery status callbacks; `POST /v1/messages` can override it per message. |
| `messageMethod`     | `POST` \| `GET` | Default `POST`.                                                            |
| `enabled`           | boolean         | Disabled applications resolve no new calls.                                |

### URL rules

Absolute URL, max 500 characters, `https://` only (`http://` when `ALLOW_INSECURE_WS=true`), no userinfo, no fragment, no whitespace/control characters. `answerUrl` is required; the others are optional.

## Create an application

`POST /v1/applications` → `201`

```json
{
  "name": "sales-bot",
  "answerUrl": "https://bot.example.com/answer",
  "messageUrl": "https://bot.example.com/sms"
}
```

## List / get / update / delete

| Method   | Path                              | Result                           |
| -------- | --------------------------------- | -------------------------------- |
| `GET`    | `/v1/applications?limit=&offset=` | Paginated envelope               |
| `GET`    | `/v1/applications/{id}`           | Application (`404` if not yours) |
| `PATCH`  | `/v1/applications/{id}`           | Updated Application              |
| `DELETE` | `/v1/applications/{id}`           | `204`                            |

`PATCH` accepts every field from create. Callback URL fields also accept `null` to clear them; `enabled` can be toggled.

## Routes

Routes authorise an application to use a number for a direction. Outbound SMS requires a route (or the number bound to the application).

### The Route object

```json
{
  "applicationId": "77aa…",
  "accountId": "0b8e…",
  "msisdn": "+919876543210",
  "direction": "outbound"
}
```

`direction` is `inbound`, `outbound` or `both`.

| Method   | Path                                                            | Notes                                                  |
| -------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| `GET`    | `/v1/applications/{id}/routes?limit=&offset=`                   | Paginated                                              |
| `POST`   | `/v1/applications/{id}/routes`                                  | Body `{ "msisdn": "+E.164", "direction": "outbound" }` |
| `DELETE` | `/v1/applications/{id}/routes?msisdn=+E.164&direction=outbound` | `204`                                                  |

The application and the number must belong to your account (`404` if not). A duplicate route is a `409`.
