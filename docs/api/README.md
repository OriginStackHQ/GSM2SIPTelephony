# GSM2SIP Telephony API

Programmable inbound and outbound voice + SMS on GSM2SIP numbers, exposed as a Plivo/Vobiz-shaped REST API.

- **Base URL (local compose):** `http://localhost:3080`
- **Interactive reference:** [http://localhost:3080/docs](http://localhost:3080/docs) (OpenAPI JSON at `/docs-json`)
- **Media:** 8 kHz μ-law only, relayed to your bot over a WebSocket (`<Stream>`).

## Hierarchy

```
docs/api/
├── README.md                  ← you are here
├── getting-started.md
├── conventions/
│   ├── authentication.md
│   ├── errors.md
│   └── pagination.md
├── resources/
│   ├── accounts.md
│   ├── gateways.md
│   ├── numbers.md
│   ├── applications.md       (and routes)
│   ├── calls.md
│   ├── messages.md
│   └── recordings.md
├── webhooks/
│   ├── README.md             (delivery, retries, event list)
│   ├── signatures.md         (X-GSM2SIP-Signature-V3)
│   ├── answer-url.md         (StartApp request + response)
│   ├── call-events.md        (Ring, Hangup)
│   ├── message-events.md     (SMS status callbacks)
│   └── stream-status.md      (media stream started/stopped/failed)
└── xml/
    ├── README.md             (<Response> document model)
    ├── stream.md             (<Stream>)
    └── record.md             (<Record>)
```

## Where to start

| I want to…                               | Read                                          |
| ---------------------------------------- | --------------------------------------------- |
| Make my first call or SMS                | [getting-started.md](getting-started.md)      |
| Understand auth, errors, paging          | [conventions/](conventions/authentication.md) |
| Look up a REST endpoint                  | [resources/](resources/accounts.md)           |
| Receive call/SMS events                  | [webhooks/](webhooks/README.md)               |
| Return media controls from my Answer URL | [xml/](xml/README.md)                         |

## Conventions

- **Transport:** JSON request and response bodies (`Content-Type: application/json`). Callbacks are `application/x-www-form-urlencoded` (POST) or query parameters (GET).
- **Field naming:** REST resources use camelCase (`fromNumber`, `answerUrl`). Callback payloads and Recording resources use Plivo's field names (`From`, `CallUUID`, `recording_id`, …).
- **Identifiers:** accounts, gateways, applications and calls are UUIDs; a number is its `+E.164` MSISDN; messages and recordings are UUIDs.
- **Timestamps:** ISO-8601 UTC in JSON resources; callbacks use `YYYY-MM-DD HH:MM:SS`.
- **Tenancy:** every object belongs to one account. Cross-account reads and writes behave as if the object does not exist (`404`).
- **Phone numbers:** always `+E.164`, for example `+919876543210`.
- **Pagination:** list endpoints take `limit`/`offset` (default 20, max 20) and return `{ api_id, meta, objects }`.
