# Answer URL

The platform requests your Answer URL for every application leg: inbound calls (the number's application), outbound calls (the per-call `answerUrl`), and transfers (the target application). Your response tells the platform where to stream media.

## The request

Method: the configured `answerMethod` (`POST` default, or `GET`).

```
POST <answerUrl>?customerId=12345&language=es
Content-Type: application/x-www-form-urlencoded
X-GSM2SIP-Signature-V3: …
X-GSM2SIP-Signature-V3-Nonce: …
```

| Field                                                    | Description                                                                               |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `From`, `To`                                             | `+E.164` parties.                                                                         |
| `RequestUUID`, `CallUUID`, `ALegUUID`, `ALegRequestUUID` | All the platform call uuid.                                                               |
| `Direction`                                              | `inbound` \| `outbound`.                                                                  |
| `Event`                                                  | `StartApp`.                                                                               |
| `CallStatus`                                             | `ringing` (inbound, before the GSM leg is answered) or `in-progress` (outbound/transfer). |

`extraHeaders` pairs are appended to the URL as individual query parameters (`?customerId=12345&language=es`); keys that collide with the fields above are dropped. On `GET`, the fields are in the query string instead of the body.

Constraints: one attempt, 5 s timeout (`ANSWER_URL_TIMEOUT_MS`), 100 KB max response, no redirects. The host must pass the SSRF policy.

## The response

Return an XML `<Response>` document (preferred) or JSON.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Stream bidirectional="true" keepCallAlive="true"
          contentType="audio/x-mulaw;rate=8000"
          statusCallbackUrl="https://bot.example.com/stream-status"
          statusCallbackMethod="POST"
          extraHeaders="tenant=acme;lang=en">
    wss://bot.example.com/ws
  </Stream>
</Response>
```

```json
{
  "uri": "wss://bot.example.com/ws",
  "extraHeaders": "tenant=acme,lang=en",
  "contentType": "audio/x-mulaw;rate=8000",
  "bidirectional": true,
  "keepCallAlive": false,
  "statusCallbackUrl": "https://bot.example.com/stream-status",
  "statusCallbackMethod": "POST"
}
```

- Exactly one `<Stream>` is required; `<Record>` is optional. See [xml/](../xml/README.md).
- The stream URI is validated like the Answer URL (absolute `wss://`/`https://`, no userinfo/fragment/control chars, max 500).
- `extraHeaders` precedence: Answer response > call DTO > application default. It **replaces**; it does not merge.
- Only `audio/x-mulaw;rate=8000` is accepted. The default here is `audio/x-mulaw;rate=8000` (Plivo's `<Stream>` default is L16, which is not supported).

## Failures

If the primary Answer URL is unreachable, times out, returns non-2xx, or returns an invalid document, the `fallbackAnswerUrl` is requested with `fallbackMethod`. If that also fails, no application leg is originated and the call is finalized as failed (cause `38`, source `answer_url`; `HangupSource=Answer XML`).

A failed transfer Answer URL keeps the current application running.
