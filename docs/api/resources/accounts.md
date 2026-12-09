# Accounts

An account is the tenant that owns every gateway, number, application, call, message and recording. Authenticate as described in [authentication.md](../conventions/authentication.md).

## The Account object

```json
{
  "id": "0b8e7a52-…",
  "authId": "AC0Y2Q4M8N…",
  "name": "Acme",
  "email": "ops@acme.test",
  "status": "active",
  "lastUsedAt": "2026-12-09T10:00:00.000Z",
  "createdAt": "2026-12-01T09:00:00.000Z",
  "updatedAt": "2026-12-09T10:00:00.000Z"
}
```

| Field                     | Type              | Description                                                    |
| ------------------------- | ----------------- | -------------------------------------------------------------- |
| `id`                      | uuid              | Account id.                                                    |
| `authId`                  | string            | HTTP Basic username.                                           |
| `name`                    | string            | Display name.                                                  |
| `email`                   | string            | Unique, case-insensitive.                                      |
| `status`                  | enum              | `active`, `suspended`, `closed`.                               |
| `lastUsedAt`              | timestamp \| null | Last authenticated request (throttled to one write per 5 min). |
| `createdAt` / `updatedAt` | timestamp         | —                                                              |

The token hash and callback secret are never included.

## Create an account (signup)

`POST /v1/accounts` — **public**, throttled by `SIGNUP_RATE_LIMIT` per `SIGNUP_RATE_TTL_MS` per IP. Returns `403` when signup is disabled (`SIGNUP_ENABLED=false`).

```json
{ "name": "Acme", "email": "ops@acme.test" }
```

The response is the Account object **plus** `authToken` and `callbackSecret`, shown only once. `409` if the email already exists.

## Get the current account

`GET /v1/accounts/me` → Account object.

## Update the current account

`PATCH /v1/accounts/me`

```json
{ "name": "Acme Corp", "email": "billing@acme.test" }
```

Both fields optional. `409` if the email is taken.

## Rotate the auth token

`POST /v1/accounts/me/token` → `200`

```json
{ "authToken": "…new 43-char token…" }
```

The previous token stops working immediately.

## Rotate the callback secret

`POST /v1/accounts/me/callback-secret` → `200`

```json
{ "callbackSecret": "…" }
```

Callbacks already in flight may still carry the previous secret; new ones use the new one. Update your signature verification.

## Close the account

`POST /v1/accounts/me/close` → `200` with the Account object.

Soft close: `status` becomes `closed`, all gateways are disabled, and the credentials are rejected afterwards. Data is retained.

## Errors

`400` invalid body · `401` bad credentials · `403` signup disabled · `409` duplicate email.
