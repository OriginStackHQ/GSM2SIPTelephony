# Gateways

A gateway is one GSM2SIP phone/device. Creating one provisions its PJSIP endpoint inside Asterisk; the SIP password is never stored or returned in plaintext.

## The Gateway object

```json
{
  "id": "9d2c…",
  "accountId": "0b8e…",
  "name": "gsm-1",
  "sipUser": "1001",
  "enabled": true,
  "deviceInfo": { "x-gw-model": "Pixel 6" },
  "lastAnnouncedAt": "2026-12-09T10:00:00.000Z",
  "createdAt": "2026-12-01T09:00:00.000Z",
  "updatedAt": "2026-12-09T10:00:00.000Z",
  "endpointState": {
    "technology": "PJSIP",
    "resource": "1001",
    "state": "online",
    "channel_ids": []
  }
}
```

| Field             | Type              | Description                                                                       |
| ----------------- | ----------------- | --------------------------------------------------------------------------------- |
| `id`              | uuid              | Gateway id.                                                                       |
| `name`            | string            | Display name, unique per account (≤ 100).                                         |
| `sipUser`         | string            | SIP username the device registers with; globally unique (`[A-Za-z0-9_.-]{1,40}`). |
| `enabled`         | boolean           | Disabled gateways are removed from Asterisk.                                      |
| `deviceInfo`      | object            | Last `X-GW-*` announcement headers (minus numbers).                               |
| `lastAnnouncedAt` | timestamp \| null | Last device announcement.                                                         |
| `endpointState`   | object \| null    | Live ARI endpoint state (read-only).                                              |

No password field is ever returned.

## Create a gateway

`POST /v1/gateways` → `201`

```json
{ "name": "gsm-1", "sipUser": "1001", "sipPassword": "a-strong-password" }
```

- `sipPassword`: 12–80 characters.
- The device authenticates with these credentials (configure them in the GSM2SIP app).
- `409` if the name or `sipUser` already exists; `400` on validation failure; `502` if Asterisk provisioning failed after the row was saved.

## List gateways

`GET /v1/gateways?limit=&offset=` → [paginated envelope](../conventions/pagination.md). Sorted oldest first.

## Get a gateway

`GET /v1/gateways/{id}` → Gateway object (`404` if not yours).

## Update a gateway

`PATCH /v1/gateways/{id}`

```json
{ "sipPassword": "new-strong-password", "enabled": false }
```

Both optional. A new password is re-provisioned into Asterisk; disabling removes the endpoint from Asterisk (and its `ps_*` rows).

## Delete a gateway

`DELETE /v1/gateways/{id}` → `204`. Removes the Asterisk provisioning too.

## Automatic number discovery

After each REGISTER the device sends an announcement listing its SIM numbers (`X-GW-Number-N`). The API stores the device info and creates any missing number (unbound) for this account. A number already owned by another account is left with its original owner and a warning is logged.

## Notes

- Gateways are identified by SIP username, not source IP.
- Only the HA1 digest of the SIP password is stored.
- Re-provisioning runs automatically when the ARI connection is re-established.
