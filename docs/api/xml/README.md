# XML document model

The Answer URL response is an XML document (or JSON) describing the media for this call.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Record recordSession="true" callbackUrl="https://bot.example.com/recording"/>
  <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">
    wss://bot.example.com/ws
  </Stream>
</Response>
```

## Rules

- The root must be `<Response>` (case-insensitive). Other instructions may precede the `<Stream>`; they are ignored.
- Exactly **one** `<Stream>` is required.
- `<Record>` is optional and at most one. A standalone `<Record>` (no `<Stream>`) is rejected.
- DTDs and external entities are refused (no XXE); never embed a `<!DOCTYPE>`.
- Attribute names are case-insensitive.
- Parse errors, a missing `<Stream>`, or an invalid URI/content type make the Answer URL attempt fail, so the `fallbackAnswerUrl` is used.

## Verbs

| Element    | Page                   |
| ---------- | ---------------------- |
| `<Stream>` | [stream.md](stream.md) |
| `<Record>` | [record.md](record.md) |

## JSON alternative

Return `Content-Type: application/json` with an object instead:

```json
{
  "uri": "wss://bot.example.com/ws",
  "extraHeaders": "tenant=acme,lang=en",
  "contentType": "audio/x-mulaw;rate=8000",
  "bidirectional": true,
  "keepCallAlive": false,
  "statusCallbackUrl": "https://bot.example.com/stream-status",
  "record": { "recordSession": true, "maxLength": 60 }
}
```

`uri` is required; the other fields match their XML attributes.
