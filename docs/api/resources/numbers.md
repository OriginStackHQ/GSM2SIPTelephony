# Numbers

A number (MSISDN) is a phone line owned by your account, bound to exactly one gateway and optionally to one application. Inbound calls and SMS to the number go to that application.

## The Number object

```json
{
  "msisdn": "+919876543210",
  "accountId": "0b8e…",
  "gatewayId": "9d2c…",
  "applicationId": "77aa…",
  "enabled": true,
  "createdAt": "2026-12-01T09:00:00.000Z",
  "updatedAt": "2026-12-09T10:00:00.000Z"
}
```

| Field           | Type         | Description                                       |
| --------------- | ------------ | ------------------------------------------------- |
| `msisdn`        | string       | `+E.164` number, globally unique.                 |
| `gatewayId`     | uuid         | The gateway that owns the SIM/line.               |
| `applicationId` | uuid \| null | Bound application (`null` = unbound).             |
| `enabled`       | boolean      | Disabled numbers cannot place or receive traffic. |

Numbers can also be auto-created when a gateway announces them (see [gateways.md](gateways.md)).

## Create a number

`POST /v1/numbers` → `201`

```json
{ "msisdn": "+919876543210", "gatewayId": "9d2c…", "applicationId": "77aa…" }
```

- `msisdn` must be strict `+E.164`.
- `gatewayId` and `applicationId` must belong to your account (`400` otherwise).
- `409` if the number already exists.

## List numbers

`GET /v1/numbers?gatewayId=&limit=&offset=` → [paginated envelope](../conventions/pagination.md).

## Get a number

`GET /v1/numbers/{msisdn}`

The `+` must be URL-encoded (`%2B`):

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" \
  "http://localhost:3080/v1/numbers/%2B919876543210"
```

`400` for a non-E.164 value, `404` if not yours.

## Update a number

`PATCH /v1/numbers/{msisdn}`

```json
{ "applicationId": "88bb…", "enabled": true }
```

- `applicationId: null` unbinds.
- Rebinding applies to the **next** call; calls in progress keep their application.
- `enabled: false` stops new traffic on the number.

## Delete a number

`DELETE /v1/numbers/{msisdn}` → `204`.
