# Webhooks

The platform calls your URLs for call and SMS events. Every callback is HTTP POST (`application/x-www-form-urlencoded`) or GET (same fields as query parameters), according to the method configured for that URL, and is signed with your account's callback secret ([signatures.md](signatures.md)).

## Where callbacks go

| Callback            | Configured on                                            | Events                                  |
| ------------------- | -------------------------------------------------------- | --------------------------------------- |
| Answer URL          | `answerUrl` (per application or per outbound call)       | `StartApp`                              |
| Fallback Answer URL | `fallbackAnswerUrl`                                      | `StartApp` when the primary fails       |
| Ring URL            | `ringUrl` (outbound only)                                | `Ring`                                  |
| Hangup URL          | `hangupUrl` (defaults to `answerUrl`)                    | `Hangup`                                |
| Message URL         | `messageUrl`                                             | `message.*`                             |
| Stream status URL   | `<Stream statusCallbackUrl>` returned by your Answer URL | stream `started` / `stopped` / `failed` |
| Recording callback  | `callbackUrl` on start-recording or `<Record>`           | recording finished                      |

## Event reference

| Event                                                                                                                                      | Page                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Answer URL request (`StartApp`)                                                                                                            | [answer-url.md](answer-url.md)         |
| `Ring`, `Hangup`                                                                                                                           | [call-events.md](call-events.md)       |
| `message.received`, `message.initiated`, `message.sent`, `message.submitted`, `message.delivered`, `message.undelivered`, `message.failed` | [message-events.md](message-events.md) |
| Stream `started` / `stopped` / `failed`                                                                                                    | [stream-status.md](stream-status.md)   |

## Delivery

- **Answer URL:** one attempt, 5 s timeout (default), max 100 KB response, no redirects. The response body is parsed as XML/JSON.
- **Notification callbacks** (ring, hangup, message, stream status, recording): fire-and-forget, 5 s timeout, up to 3 attempts with 1 s → 4 s backoff. A `4xx` other than `408`/`429` is not retried. Your response body is ignored.
- **Stream status:** 2 s timeout, one attempt.
- Respond `2xx` quickly and do slow work asynchronously.
- Redirects are treated as errors, and the target host must pass the SSRF policy (public address or an entry in `WS_ALLOWED_HOSTS`).
- Callbacks are sent to the URL as configured; keep them idempotent (retries and duplicates happen).
