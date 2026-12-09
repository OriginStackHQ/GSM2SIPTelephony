# Errors

Errors use NestJS's default exception body:

```json
{
  "statusCode": 409,
  "message": "number is already handling a call",
  "error": "Conflict"
}
```

Validation failures return `400`; `message` lists the field-level problems (from the Zod schema).

## Status codes

| Code  | Meaning             | Typical cause                                                                        |
| ----- | ------------------- | ------------------------------------------------------------------------------------ |
| `200` | OK                  | Read, update, transfer, start recording, token/secret rotation.                      |
| `201` | Created             | Create gateway/application/number/account, place a call.                             |
| `202` | Accepted            | SMS handed to the gateway (`POST /v1/messages`).                                     |
| `204` | No Content          | Delete, hangup, stop recording.                                                      |
| `400` | Bad Request         | Invalid body/query (bad E.164, unknown URL scheme, bad UUID, unsupported option).    |
| `401` | Unauthorized        | Missing/invalid Basic credentials.                                                   |
| `403` | Forbidden           | Signup disabled, or an application is not authorised for that number.                |
| `404` | Not Found           | Unknown object, or one owned by another account, or a live/CDR mismatch on calls.    |
| `409` | Conflict            | Duplicate name/number/email, number already in a call, call not live or not bridged. |
| `429` | Too Many Requests   | Global throttle (120 req/min) or signup throttle.                                    |
| `502` | Bad Gateway         | Asterisk/ARI, PJSIP provisioning or S3 operation failed.                             |
| `503` | Service Unavailable | Health check failing, API shutting down, or recording storage not configured.        |

## Notes

- Tenant isolation is expressed as `404`: a resource owned by another account is indistinguishable from a missing one.
- `409` on `POST /v1/calls` can also mean the gateway is disabled, or the number already has a live call (one live call per number).
- `502` responses usually mean the change was saved but Asterisk could not be updated; reconcile and retry.
