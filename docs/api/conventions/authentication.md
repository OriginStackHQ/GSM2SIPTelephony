# Authentication

Every `/v1/*` endpoint authenticates with **HTTP Basic** using an account's `authId` (username) and `authToken` (password). This mirrors Plivo's `auth_id`/`auth_token` model.

```
Authorization: Basic base64(authId:authToken)
```

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" http://localhost:3080/v1/calls
```

Public endpoints (no credentials): `GET /`, `GET /health`, `GET /docs*`, and `POST /v1/accounts` (signup).

## Credentials

| Value            | Where it comes from | Notes                                                                |
| ---------------- | ------------------- | -------------------------------------------------------------------- |
| `authId`         | Signup response     | Stable identifier, `AC` + 30 Crockford base32 characters.            |
| `authToken`      | Signup response     | Secret. Rotate with `POST /v1/accounts/me/token`.                    |
| `callbackSecret` | Signup response     | Signs callbacks. Rotate with `POST /v1/accounts/me/callback-secret`. |

The token is stored server-side only as a SHA-256 hash; the callback secret is encrypted at rest. Neither is ever returned by `GET /v1/accounts/me`. See [resources/accounts.md](../resources/accounts.md).

## Behavior

- A missing, malformed, unknown or wrong credential returns the **same** `401`:

  ```json
  {
    "statusCode": 401,
    "message": "invalid credentials",
    "error": "Unauthorized"
  }
  ```

  with `WWW-Authenticate: Basic realm="gsm2sip"`. The API does not reveal whether the `authId` exists or the token was wrong.

- A suspended or closed account is rejected like a bad credential.
- Rotating the token invalidates the previous one immediately; every client must switch at once.
- Rotating the callback secret affects future callbacks only.

## Internal (edge) endpoints

`/internal/*` endpoints are not part of the customer API. They are called by the media edge with a shared `x-edge-token` header (constant-time compared) and are not documented here.
