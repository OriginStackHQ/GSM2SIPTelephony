# GSM2SIP Telephony — Architecture and Operations

Status: current
Scope: GSM2SIPTelephony control plane, Asterisk `chan_websocket`, bot media legs
Related: `PLAN.md` §6.5, §7, `apps/api/src/modules/calls/dial-string.ts`

## Current implementation

- **Callbacks** live in `apps/api/src/modules/callbacks/`: `callback-types.ts`,
  `callback-format.ts`, `callback-signer.ts`, `callbacks.service.ts`, and
  `callbacks.module.ts`. `CallbacksModule` owns the named `callbacks` HTTP client
  and exports `CallbackSigner` + `CallbacksService`; `CallsModule` and
  `MessagesModule` import it.
- **Calls** are split in `apps/api/src/modules/calls/` into
  `CallLifecycleService` (state machine, watchdog, finalize, drain),
  `CallOriginationService` (application-leg originate), `CallCallbacksService`
  (ring/hangup form callbacks), and `CallSweeperService` (boot + cron orphan
  sweeps).
- **Messages** are split in `apps/api/src/modules/messages/` into
  `MessagesService` (send/get/list + shared enqueue/callback helpers),
  `MessageEventsService` (announcements, delivery reports, inbound SMS),
  `MessageSweeperService` (stale queued SMS), and `message-callback.ts`
  (Plivo-style SMS callback payload).
- **ws-edge** is split in `apps/ws-edge/src/` into `relay.ts` (media relay),
  `grants.ts` (redeem/cache), `http.ts` (HTTP server, upgrade, health,
  shutdown), `log.ts`, and a bootstrap-only `index.ts`.
- **SSRF** uses `ipaddr.js` in `packages/telephony-common/src/safe-url.ts`;
  IPv4-mapped, NAT64, 6to4, and zone IDs are handled.
- **Codec**: μ-law only. `apps/ws-edge/src/wire.ts` (`mediaFormat()` /
  `frameSizeFor()`), `apps/api/src/modules/media-grants/media-grants.service.ts`,
  and `packages/database/src/schema/media-grant.entity.ts` allow only `ulaw`;
  migration `0016_media_grant_codec_ulaw` sets the DB check.
- **Accounts**: each tenant has `auth_id` + `auth_token` (HTTP Basic,
  Plivo-style) and one callback secret encrypted with `WS_CREDENTIAL_KEY`.
  `POST /v1/accounts` issues them once; there is no platform API key. The
  callback secret signs that account's Answer URL, ring/hangup, stream-status,
  and SMS callbacks (`accounts.service.ts`, `account-auth.guard.ts`,
  `callbacks.service.ts`).
- **Observability**: every response carries `X-Request-Id`; logs are JSON by
  default (`LOG_JSON`), with `requestId` and `callId`/`messageId` on detail
  routes (`apps/api/src/common/logging/request-id.middleware.ts`,
  `app-logger.ts`).
- **Pagination**: list endpoints (`/v1/calls`, `/v1/messages`, `/v1/numbers`,
  `/v1/gateways`, `/v1/applications`, `/v1/applications/{id}/routes`,
  `/v1/recordings`) take Plivo-style
  `limit`/`offset` (default 20, max 20) and return
  `{ api_id, meta: { limit, offset, total_count, next, previous }, objects }`
  (`apps/api/src/common/utils/pagination.ts`).
- **Live vs CDR**: `GET /v1/calls/{uuid}?status=live` returns only active calls
  (`queued`, `ringing`, `in-progress`) and 404s once terminal; the plain
  `GET /v1/calls/{uuid}` returns the finalized CDR and 404s while live.
  `GET /v1/calls?status=live` lists only active calls
  (`calls.controller.ts`, `calls.service.ts`).
- **Message fidelity**: `messages` stores `encoding`, `smsc`, `smsc_status`,
  `reported_at` (`packages/database/src/schema/message.entity.ts`); inbound
  `X-SMS-Received` sets `createdAt`; outbound parts and encoding are measured at
  send time (`messages.service.ts`, `message-events.service.ts`).
- **Shutdown**: `SIGTERM` stops new calls and finalizes live calls cleanly
  (`CallLifecycleService.beforeApplicationShutdown()`).
- **Tests**: `pnpm test` (unit) and optional `pnpm test:e2e` against a disposable
  `E2E_DATABASE_URL`; live checks run against the running API.

## Accounts and authentication

The control plane is multi-tenant. Every account owns its gateways, numbers,
applications, routes, calls, messages, and media grants; cross-tenant lookups
return `404`.

- **Signup**: `POST /v1/accounts` (public, throttled by `SIGNUP_RATE_LIMIT` /
  `SIGNUP_RATE_TTL_MS`) creates an account from a required `name` and unique,
  case-insensitive `email`, and returns `authId`, `authToken`, and
  `callbackSecret` **once**. Set `SIGNUP_ENABLED=false` to make creation
  operator-only.
- **Authentication**: HTTP Basic `auth_id:auth_token`, Plivo-style. The token is
  hashed (SHA-256) at rest and compared in constant time. `X-API-Key` and
  `API_KEY` are gone.
- **Self endpoints**: `GET/PATCH /v1/accounts/me`,
  `POST /v1/accounts/me/token` (rotates immediately),
  `POST /v1/accounts/me/callback-secret`, and `POST /v1/accounts/me/close`
  (soft close, disables the account's gateways and rejects credentials).
- **Callbacks**: each account has one callback secret, encrypted with
  `WS_CREDENTIAL_KEY`; it signs that account's callbacks. Rotating it affects
  future callbacks only.
- **Schema**: every tenant table has `account_id NOT NULL`. `sip_user` and
  `msisdn` stay globally unique; number auto-discovery keeps an MSISDN with its
  original owner and logs cross-account collisions.

## 1. Decision

Make the platform **look like Plivo to the bot** and use Pipecat's stock
`PlivoFrameSerializer`.

| Route                      | URL source  | Serializer             | Asterisk dial            | Bot wire   |
| -------------------------- | ----------- | ---------------------- | ------------------------ | ---------- |
| **Edge adapter (default)** | `answerUrl` | `PlivoFrameSerializer` | `WebSocket/edge/c(ulaw)` | Plivo JSON |

In Pipecat every route uses the same pipeline:

```python
transport = FastAPIWebsocketTransport(
    websocket=websocket,
    params=FastAPIWebsocketParams(
        audio_in_enabled=True,
        audio_out_enabled=True,
        add_wav_header=False,
        serializer=serializer,  # PlivoFrameSerializer by default
    ),
)
```

Only the serializer changes; the transport, pipeline, frame types, and bot code
do not. That is the purity goal: the bot sees Plivo's contract, not Asterisk's.
`PlivoFrameSerializer` is 8 kHz μ-law, so every websocket app uses `c(ulaw)`.

Plivo parity means:

1. A websocket application publishes an **Answer URL** in `answerUrl`. We
   POST/GET it per application leg with Plivo's field names and expect a Plivo
   `<Response><Stream>`.
2. We open the media WebSocket to the URL the application returned. A bot with a
   fixed endpoint simply returns a constant `<Stream>`.
3. The bot speaks **Plivo's wire protocol** — JSON `start` / `media` /
   `playAudio` / `dtmf` / `clearAudio` / `checkpoint` / `sendDTMF` with base64
   audio — so a stock `PlivoFrameSerializer` bot works unchanged apart from
   `auto_hang_up=False` (required here).
4. `extraHeaders` arrives as `extra_headers` on `start`, `media`, and `dtmf`.
5. `statusCallbackUrl`, `keepCallAlive`, `contentType`, and `bidirectional`
   behave like Plivo's `<Stream>`.

The only structural difference from Plivo is the `[edge]` hop: Asterisk 22.10.1
cannot dial an inline URL, so it dials a stable section and the edge connects to
the resolved bot URL. From the bot's side the contract is identical.

Inbound and outbound media are websocket-only. The Answer URL response decides
the media; there is no `targetType` or PJSIP dial-string application.

## 2. Why

- **Every major provider uses inverted dispatch.** Plivo, Vobiz, Twilio, Telnyx,
  and Exotel all deliver media by opening a WebSocket to a URL the application
  supplies at call time. Plivo gets it from the Answer URL response; Vobiz from
  the application's Answer URL; Twilio from TwiML; Telnyx from `stream_url`;
  Exotel from `StreamUrl`. The implementation reproduces that model.
- **No `mediaUri`.** None of these providers has a per-application media-URL
  field, so the implementation does not add one. A bot with a fixed endpoint returns a
  constant `<Stream>` from its Answer URL; the result is the same and the API
  surface stays Plivo-shaped.
- **Pipecat explicitly supports these providers over WebSocket.** Its telephony
  overview lists Twilio, Telnyx, Plivo, and Exotel as WebSocket providers and
  says WebSocket is best for simple workflows, with call control managed by the
  provider. Here Asterisk/ARI is the call-control layer.
- **The serializer is the only difference.** `PlivoFrameSerializer` plugs into
  `FastAPIWebsocketTransport`; the transport, pipeline, and frames are the same
  as any other Pipecat transport. The Plivo wire keeps bot code provider-shaped
  and stops Asterisk control from leaking into it.
- **The bot protocol is the compatibility boundary.** Dispatch alone is not
  Plivo parity: a Plivo bot expects `start`/`media`/`playAudio` JSON and base64
  audio. The edge adapter supplies that boundary; the stock serializer consumes
  it.
- **Concurrency is preserved.** Asterisk opens one WebSocket per call
  (`per_call_config`); the bot remains a WebSocket server. The edge multiplexes
  many calls and scales horizontally.

## 3. Call paths

### 3.1 One edge route for every websocket app

Every application has an `https://` `answerUrl` (Answer URL) and goes through
the edge. A bot with a fixed endpoint returns a constant
`<Response><Stream>wss://…</Stream></Response>`.
`websocket_client.conf` keeps only the stable `[edge]` section.

### 3.2 Edge adapter (`answerUrl`)

This is the default route. The bot runs the stock `PlivoFrameSerializer`; the
edge supplies Plivo's wire contract.

```
API before originating the app leg
  POST/GET answerUrl  (form-encoded/query, Plivo fields, V3-signed)
  app returns <Response><Stream …>wss://bot…</Stream></Response>
  validate URL + attributes
  resolve extraHeaders (response > call DTO)
  create a call-scoped media grant (codec, attrs)
        │
        ▼
dial: WebSocket/edge/c(${codec})v(grant=<opaque>,callId=…,toNumber=…,
                                 fromNumber=…,gateway=…,direction=…)f(json)

Asterisk ──WS──► edge ──redeem grant──► API ──uri + attrs──► edge
                    │
                    └──WS──► bot (Plivo JSON: start, media, playAudio, dtmf …)
```

### 3.3 Selection in `originateAppLeg()`

Always resolve the Answer URL, then dial the edge:

```ts
function dialFor(ctx: DialContext): string {
  return `WebSocket/edge/c(${ctx.codec})v(grant=${enc(ctx.grantId)},${common(ctx)})f(json)`;
}
```

- Inbound calls resolve the bound application's `answerUrl`; outbound calls
  carry `answerUrl` in the create-call request. There is no `targetType` and no
  PJSIP dial-string application. `CallStatus` is `ringing` (inbound) or
  `in-progress` (outbound/transfer).
- `codec` is always `ulaw` (stock `PlivoFrameSerializer`).
- `f(json)` selects JSON control on the edge connection (structured
  `MEDIA_START`/`DTMF_END`/marks) so the adapter parses events reliably. It does
  not change media. Only the edge dial gets `f(json)`.

## 4. Data model

### 4.1 `applications`

A Plivo/Vobiz-shaped voice application:

```
answer_url             varchar(500) not null  -- Answer URL
answer_method          varchar(8)             -- 'POST' | 'GET', default 'POST'
fallback_answer_url    varchar(500)           -- used when answer_url fails
fallback_method        varchar(8)             -- 'POST' | 'GET', default 'POST'
hangup_url             varchar(500)           -- defaults to answer_url
hangup_method          varchar(8)             -- 'POST' | 'GET', default 'POST'
message_url            varchar(500)           -- inbound SMS + outbound status callback
message_method         varchar(8)             -- 'POST' | 'GET', default 'POST'
enabled                boolean not null default true
```

Rules:

- `answer_url` is required and must be an absolute `https://` URL (no userinfo,
  no fragment, no whitespace/control characters, max 500; `http://` only with
  `ALLOW_INSECURE_WS=true`).
- `fallback_answer_url` is requested when `answer_url` is unreachable, times
  out, or returns invalid XML.
- `hangup_url` defaults to `answer_url` when unset.
- `answer_method`, `fallback_method`, `hangup_method`, and `message_method` are
  `POST` (default) or `GET`; `GET` sends the same fields as query parameters.
- There is no `target_type`, per-application `callback_secret`, `content_type`,
  `bidirectional`, `keep_call_alive`, `status_callback_*`, `ring_*`, or
  `extra_headers`. Stream attributes come from the Answer URL response; the
  `extraHeaders` pairs travel as individual Answer URL query parameters;
  callbacks are signed with the owning account's callback secret.

### 4.2 `media_grants`

```
media_grants
  id                    uuid primary key
  account_id            uuid not null references accounts(id)
  call_uuid             uuid not null references calls(uuid) on delete cascade
  application_id        uuid references applications(id) on delete cascade
  route                 varchar(16) not null     -- 'edge'
  uri                   varchar(500) not null
  extra_headers         varchar(1000)
  content_type          varchar(64)              -- Plivo contentType
  codec                 varchar(16)              -- 'ulaw' only
  bidirectional         boolean not null default false   -- Plivo default; resolved value
  keep_call_alive       boolean not null default false
  status_callback_url   varchar(500)
  status_callback_method varchar(8)
  status_callback_secret varchar(256)            -- encrypted; account callback secret
  expires_at            timestamptz not null
  created_at            timestamptz not null default now()
```

Rules:

- TTL: 12 h safety cap. Delete on call `finalize()`; a periodic job removes
  expired rows. Do not use a short cap: a long call may reconnect and must still
  redeem its grant.
- Redeem checks the call is live; the grant is reusable until expiry so the edge
  can reconnect without re-calling the Answer URL.
- The id is a random UUID and is the only grant value in the dial string.
- `status_callback_secret` is the owning account's callback secret, encrypted at
  rest. It is decrypted only in the redeem response so the edge can sign stream
  status callbacks; it never appears in the dial string or logs.

### 4.3 `messages`

`messages` stores the SMS record plus fidelity fields:

```
encoding       varchar(16)      -- GSM7 | UCS2 | 8BIT | UNKNOWN
smsc           varchar(64)      -- service centre from X-SMS-Smsc
smsc_status    varchar(32)      -- raw X-SMS-Status
reported_at    timestamptz      -- X-SMS-At from the delivery report
```

- Inbound `X-SMS-Received` sets `createdAt` (the gateway's arrival time).
- Outbound `parts` and `encoding` are measured at send time with the same rules
  as Android's `SmsMessage.calculateLength`.
- Delivery reports update `parts`, `encoding`, `smsc`, `smsc_status`, and
  `reported_at` without moving the status backwards.

## 5. API

### 5.1 Application create/update

```jsonc
POST /v1/applications
{
  "name": "sales-bot",

  // answerUrl is the per-application Answer URL
  "answerUrl": "https://bot.example.com/answer",
  "answerMethod": "POST",                     // optional; POST (default) or GET

  "fallbackAnswerUrl": "https://bot.example.com/fallback",
  "fallbackMethod": "POST",
  "hangupUrl": "https://bot.example.com/hangup",
  "hangupMethod": "POST",
  "messageUrl": "https://bot.example.com/sms",
  "messageMethod": "POST",
  "enabled": true
}
```

Validation:

- `answerUrl`: absolute `https://`, no userinfo, no fragment, no
  whitespace/control characters, max 500 (`http://` only with
  `ALLOW_INSECURE_WS=true`).
- `fallbackAnswerUrl`, `hangupUrl`, and `messageUrl` use the same
  URL rules.
- SSRF is enforced at call time, not only on save: resolve the host and reject
  loopback, private, link-local, multicast, and metadata ranges unless the host
  matches `WS_ALLOWED_HOSTS`. No redirects.
- There is no `targetType`, `callbackSecret`, `contentType`, `bidirectional`,
  `keepCallAlive`, `statusCallback*`, `ring*`, or `extraHeaders`. Stream
  attributes come from the Answer URL response; callbacks are signed with the
  owning account's callback secret.
- `hangupUrl` defaults to `answerUrl` when unset; `enabled` defaults to `true`.
- `messageUrl`: inbound SMS and every outbound delivery-status change are sent
  there; see §5.2.2.

### 5.2 `answerUrl` contract (Plivo-compatible Answer URL)

Request — `application/x-www-form-urlencoded` on POST, or the same fields as a
query string on GET (`answerMethod`):

```
POST <answerUrl>?customerId=12345&language=es
Content-Type: application/x-www-form-urlencoded
X-GSM2SIP-Signature-V3: <base64 HMAC-SHA256>
X-GSM2SIP-Signature-V3-Nonce: <nonce>

From=+E164
To=+E164
RequestUUID=<call uuid>
CallUUID=<call uuid>
Direction=inbound | outbound
Event=StartApp
CallStatus=ringing | in-progress
ALegUUID=<call uuid>                 # Plivo field
ALegRequestUUID=<call uuid>          # Plivo field (API-initiated outbound)
```

- `answerMethod` is `POST` (default) or `GET`; `GET` appends the fields to the
  configured URL and signs the resulting query string.
- `X-GSM2SIP-Signature-V3` is the base64 HMAC-SHA256 of the V3 signing string
  with the owning account's callback secret; see §5.2.1.
- `CallStatus`: `ringing` for inbound before we answer the GSM leg;
  `in-progress` for outbound and transfers.
- `CallUUID`, `RequestUUID`, `ALegUUID`, and `ALegRequestUUID` are all the
  **platform call uuid** (`calls.uuid`). They are not a third-party Plivo call
  uuid; the Plivo names are kept so Plivo-shaped answer servers and bots read the
  field they expect.
- `extraHeaders`: the current effective pairs are appended to the
  `answerUrl` query string as individual parameters (`?customerId=12345&language=es`),
  not in the form body, so a Plivo-shaped answer server reads them directly.
  Keys that collide with callback fields (`From`, `To`, `CallUUID`, …) are
  dropped. Inbound calls have no per-call `extraHeaders`, so none are added.
  A Pipecat-style answer server adds these pairs as individual query parameters
  on the `<Stream>` WebSocket URL; `PlivoFrameSerializer` does not read
  `start.extra_headers`.
- Unknown fields are ignored by Plivo-shaped servers, so a server written for
  Plivo works with minimal change.
- One attempt per URL, no retries. Default timeout 5 s
  (`ANSWER_URL_TIMEOUT_MS`; Plivo uses 15 s), max response 100 KB (Plivo's
  limit). The endpoint should be fast and idempotent.
- If `answerUrl` is unreachable, times out, or returns invalid XML, the
  application's `fallbackAnswerUrl` is requested with `fallbackMethod`. If that
  also fails, the call is finalized as `failed` (`hangupSource = answer_url`).
- Outbound calls carry `answerUrl`/`answerMethod`, `ringUrl`/`ringMethod`,
  `hangupUrl`/`hangupMethod`, and `extraHeaders`, mirroring Plivo/Vobiz. The
  service signs with the owning account's callback secret; there is no
  `applicationId`, `targetType`, or per-call secret. A transfer still targets an
  application.

#### 5.2.1 V3 callback signature

Every callback (`answerUrl`, `fallbackAnswerUrl`, `hangupUrl`, stream
`statusCallbackUrl`, `messageUrl`; `ringUrl` on outbound only) carries:

```
X-GSM2SIP-Signature-V3: <base64 HMAC-SHA256(secret, payload)>
X-GSM2SIP-Signature-V3-Nonce: <nonce>
```

`payload` ends with `.` + nonce.

- `POST`: the decoded request URL (its own query string re-sorted if present;
  when both a query string and form fields exist, a `.` separates them), then
  the sorted form fields as `namevalue` pairs, then `.` + nonce.
- `GET`: the decoded request URL with the callback fields included in its
  query string, sorted by name (only the first value for a repeated name),
  then `.` + nonce.

Sorting is byte-wise and case-sensitive. Keep the exact scheme, authority, and
path (`https://host` stays without a trailing `/`; explicit ports are
preserved) and use the decoded path. Because the inputs are the request URL
and form/query values, a verifier reconstructs the string without the original
JSON. Compare signatures in constant time. The reference implementation is
`packages/callback-signature` (`signV3`/`v3Payload`), shared by the API and
ws-edge.

Every callback (`answerUrl`, `fallbackAnswerUrl`, `hangupUrl`, stream
`statusCallbackUrl`, `messageUrl`) signs with the owning account's callback
secret. Stream status callbacks use the secret copied into the media grant
(§4.2, §5.4), which is the same value. There is no per-application secret.

Response — Plivo XML (preferred) or JSON:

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

```jsonc
{
  "uri": "wss://bot.example.com/ws",
  "extraHeaders": "tenant=acme,lang=en",
  "contentType": "audio/x-mulaw;rate=8000",
  "bidirectional": true,
  "keepCallAlive": false,
  "statusCallbackUrl": "https://bot.example.com/stream-status",
}
```

Rules:

- XML: require a `<Response>` root (other instructions may precede the
  single `<Stream>`); parse with DTD/external entities disabled (no XXE);
  exactly one `<Stream>`; its text is the URI.
- Used attributes: `extraHeaders`, `contentType`, `bidirectional`,
  `keepCallAlive`, `statusCallbackUrl`, `statusCallbackMethod`. `bidirectional`
  defaults `false`, `keepCallAlive` defaults `false`, `contentType` defaults
  `audio/x-mulaw;rate=8000` (a deliberate deviation: Plivo's `<Stream>` default
  is `audio/x-l16;rate=8000`, which is not supported here — a
  Plivo-compatible answer must set μ-law explicitly).
- `contentType` must be `audio/x-mulaw;rate=8000`; L16 is rejected. Only μ-law
  is supported.
- JSON response fields override the application defaults for this call only.
- `extraHeaders` from the response wins over the call DTO, which wins over the
  application default (§6). It **replaces**, it does not merge key-by-key; the
  request includes the current value so the server can echo/extend it.
- The response `uri` is validated like the Answer URL (absoluteness, scheme,
  userinfo, fragments, control characters, max 500).

Failure mapping:

- Non-2xx, timeout, unparseable body, invalid URI/contentType, or missing
  `<Stream>`/`uri`: do not originate the app leg; finalize with `cause=38`
  and `source="answer_url"`. The internal `HangupSource` includes `"answer_url"`
  (`apps/api/src/modules/calls/call-status.ts`); the callback maps it to
  `Answer XML`, and `resolveEndStatus()` maps it to `failed`.
- A transfer whose Answer URL fails keeps the current application running.

Ring and hangup callbacks use the same form/query encoding and V3 signature:

- `ringUrl` (outbound only): `From`, `To`, `RequestUUID`, `CallUUID`,
  `Direction`, `Event=Ring`, `CallStatus=ringing`, `SessionStart`.
- `hangupUrl`: the same base fields with `Event=Hangup`, the terminal
  `CallStatus`, `StartTime`, `AnswerTime`, `EndTime`, `Duration` (talk time in
  seconds; `0` when unanswered), `BillDuration` (same value),
  `HangupCauseCode` (Q.850, always set), `HangupCauseName` (Q.850 name, e.g.
  `NORMAL_CLEARING`), and `HangupSource` (`Caller`, `Callee`, `GSM2SIP`,
  `API Request`, `Answer XML`, `Error`, `Unknown`). `GSM2SIP` covers
  platform/app-initiated hangups (the app leg ended the call, or a timeout);
  `Callee` is only the human on the GSM leg.

#### 5.2.2 SMS callbacks (`messageUrl`)

Uses the same form/query encoding and V3 signature as §5.2.1. `messageUrl` is
called for every message event of an application.

- inbound SMS stored from the gateway: `message.received`
- outbound `POST /v1/messages` (`applicationId` required; SMS still uses an application):
  `message.initiated` (queued), `message.sent`
- gateway delivery reports: `message.submitted`, `message.delivered`,
  `message.undelivered`, `message.failed`
- the stale-queued sweep: `message.failed`

Fields follow Plivo's SMS callback names:

```
POST <messageUrl>
Content-Type: application/x-www-form-urlencoded
X-GSM2SIP-Signature-V3: <base64 HMAC-SHA256>
X-GSM2SIP-Signature-V3-Nonce: <nonce>
X-GSM-Event: message.received | message.initiated | …

From=+E164
To=+E164
MessageUUID=<message uuid>
Type=sms
Direction=inbound | outbound
Event=<event>
Status=received | queued | sent | submitted | delivered | undelivered | failed
Text=<body>           # inbound only
Units=<parts>         # outbound only; 1 before a report arrives
ErrorReason=<reason>  # failures only; the gateway's text reason, not a Plivo code
```

- `MessageUUID` is `messages.uuid`; inbound retries reuse the gateway's
  `X-SMS-Id`, so a duplicate MESSAGE cannot produce a second callback.
- `Status` mirrors Plivo's values; `message.sent` is `sent` even though the
  stored row remains `queued` until a gateway report arrives.
- Fire-and-forget with a 5 s timeout and 3 attempts; signed with the owning
  account's callback secret.

### 5.3 Plivo wire contract (edge → bot)

The edge presents exactly this to the bot.

`start` (once, sequence 1):

```json
{
  "event": "start",
  "sequenceNumber": 1,
  "start": {
    "callId": "<call uuid>",
    "streamId": "<random uuid>",
    "accountId": "<application uuid>",
    "tracks": ["inbound"],
    "mediaFormat": { "encoding": "audio/x-mulaw", "sampleRate": 8000 }
  },
  "extra_headers": "customerId=12345;language=es"
}
```

`media` (each 20 ms frame):

```json
{
  "event": "media",
  "sequenceNumber": 42,
  "streamId": "<uuid>",
  "media": {
    "track": "inbound",
    "timestamp": "1705312200000",
    "chunk": 41,
    "payload": "<base64 audio>"
  },
  "extra_headers": "customerId=12345;language=es"
}
```

`dtmf` (from Asterisk `DTMF_END`):

```json
{
  "event": "dtmf",
  "sequenceNumber": 50,
  "streamId": "<uuid>",
  "dtmf": { "track": "inbound", "digit": "5", "timestamp": "1705312250000" },
  "extra_headers": "customerId=12345;language=es"
}
```

Bot → edge:

| Event        | Edge action                                                                                                                                                                                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `playAudio`  | `media.contentType`, `media.sampleRate`, `media.payload` (base64). The stock serializer sends the bare `audio/x-mulaw`; accept it with `sampleRate=8000`, decode → binary frames to Asterisk. Reject a mismatched rate or type.                                      |
| `clearAudio` | Send `FLUSH_MEDIA` to Asterisk, clear the edge's `paused`/`playing` state and queued audio, reply `clearedAudio`. Best effort: a frame already in flight may still play.                                                                                             |
| `checkpoint` | Flush buffered audio (`STOP_MEDIA_BUFFERING`), then `MARK_MEDIA` with `correlation_id=name` (names are capped to at most 64 characters and within Asterisk's 128-byte TEXT frame, so both commands fit). On `MEDIA_MARK_PROCESSED`, send `playedStream` with `name`. |
| `sendDTMF`   | `{"event":"sendDTMF","dtmf":"1234#"}` (`dtmf` is the digit string) → API internal `POST /internal/calls/{callId}/dtmf` → ARI `POST /channels/{gsmChannelId}/dtmf`.                                                                                                   |

`clearedAudio` / `playedStream`:

```json
{ "event": "playedStream", "sequenceNumber": 75, "streamId": "<uuid>", "name": "greeting-complete" }
{ "event": "clearedAudio", "sequenceNumber": 76, "streamId": "<uuid>" }
```

`extra_headers` is sent on `start`, `media`, and `dtmf` (as Plivo does). It is the
internal `key1=value1,key2=value2` string converted to `key1=value1;key2=value2`.

Identifiers: `start.callId` is the platform call uuid (`calls.uuid`), not a Plivo
call uuid. `start.accountId` is the application uuid for inbound/transfer calls
and an empty string for outbound calls (no application row). `streamId` is
generated by the edge per media connection and is the same on every event for
that connection; it changes on reconnect.

Codec mapping:

| Plivo `contentType`                 | Asterisk codec | `mediaFormat`         | 20 ms bytes |
| ----------------------------------- | -------------- | --------------------- | ----------- |
| `audio/x-mulaw;rate=8000` (default) | `ulaw`         | `audio/x-mulaw`, 8000 | 160         |

Only μ-law is supported. The API types, the edge
(`mediaFormat()`/`frameSizeFor()`), and the `media_grants` check allow only
`ulaw`; L16 is rejected at resolution.

Normalize `playAudio.media.contentType` by stripping parameters: the stock
serializer sends `audio/x-mulaw` (no `;rate=`), while the `<Stream>`/grant value
is `audio/x-mulaw;rate=8000`. For the μ-law route require the base type
`audio/x-mulaw` and `sampleRate=8000`; anything else is logged and ignored.

`bidirectional=false` still streams `media` to the bot but ignores `playAudio`.
`tracks` is always `["inbound"]` (caller audio); we do not echo the bot's own
audio back.

**Auto hang-up caveat:** `PlivoFrameSerializer` defaults `auto_hang_up=True`,
which calls **Plivo's REST API** and will fail on our platform. A Plivo bot must
set `auto_hang_up=False` and close the WebSocket to end the call. Document this
prominently.

### 5.4 Media grant endpoints

Internal, service-to-service only:

```
POST /internal/media-grants/{id}/redeem
x-edge-token: <MEDIA_EDGE_TOKEN>

200 {
  "callId": "<uuid>",
  "applicationId": "<uuid>" | null,
  "uri": "wss://…",
  "extraHeaders": "…",
  "contentType": "audio/x-mulaw;rate=8000",
  "codec": "ulaw",
  "bidirectional": true,
  "keepCallAlive": false,
  "statusCallbackUrl": "…",
  "statusCallbackMethod": "POST",
  "statusCallbackSecret": "…"
}

404  unknown or expired grant
409  call is not live
```

- Guarded by `MediaEdgeGuard` (`x-edge-token`), not account credentials.
- The edge sends its `callId`; the API verifies it matches the grant.
- `extraHeaders` is the internal comma form; the Plivo adapter converts it to
  `;` for `extra_headers`.
- No bot credentials are returned: the edge uses system TLS trust and sends no
  `Authorization` header to the bot.
- `statusCallbackSecret` is the app's callback secret, decrypted only for this
  response. The edge uses it to sign `started`/`stopped`/`failed` callbacks.

### 5.5 Internal DTMF endpoint

```
POST /internal/calls/{callId}/dtmf
x-edge-token: <MEDIA_EDGE_TOKEN>
{ "digits": "1234#" }

204  sent
404  call is not live or unknown
```

The API calls `ari.sendDtmf(gsmChannelId, digits)` →
`POST /channels/{channelId}/dtmf?dtmf=…`. Keep ARI credentials out of the edge.

### 5.6 Pipecat bot integration

Default — stock Plivo serializer (no custom protocol code):

```python
from pipecat.runner.utils import parse_telephony_websocket
from pipecat.serializers.plivo import PlivoFrameSerializer
from pipecat.transports.websocket.fastapi import (
    FastAPIWebsocketTransport,
    FastAPIWebsocketParams,
)

async def run_bot(websocket):
    await websocket.accept()
    _, call = await parse_telephony_websocket(websocket)  # consumes `start`
    serializer = PlivoFrameSerializer(
        stream_id=call["stream_id"],
        call_id=call["call_id"],
        params=PlivoFrameSerializer.InputParams(
            audio_in_sample_rate=8000,
            audio_out_sample_rate=8000,
            auto_hang_up=False,  # never call Plivo's REST API from here
        ),
    )
    transport = FastAPIWebsocketTransport(
        websocket=websocket,
        params=FastAPIWebsocketParams(
            audio_in_enabled=True,
            audio_out_enabled=True,
            add_wav_header=False,
            serializer=serializer,
        ),
    )
    # same pipeline as any other transport
```

The stock `PlivoFrameSerializer` runs at 8 kHz; set
`PipelineParams(audio_in_sample_rate=8000, audio_out_sample_rate=8000)`.

Notes:

- `auto_hang_up=False` is mandatory: the default calls Plivo's REST API. End the
  call by closing the WebSocket with a normal close (`1000`); the relay closes
  the GSM side. An abnormal close keeps the 30 s reattach window.
- A conversational bot must set `bidirectional="true"` in `<Stream>` (or the
  application default); the Plivo default is `false` and `playAudio` is ignored.
- `parse_telephony_websocket` consumes `start`; `PlivoFrameSerializer.deserialize`
  then sees only `media`/`dtmf`.
- A Plivo bot sends `checkpoint`/`sendDTMF` as
  `OutputTransportMessageFrame({"event": ...})`; the serializer passes the JSON
  through.
- `PlivoFrameSerializer` is μ-law only at 8 kHz.

### 5.7 Recordings

Whole-call recording (the mixed bridge audio) stored in S3:

```
POST   /v1/calls/{uuid}/record    # start: fileFormat, timeLimit, callbackUrl, callbackMethod, recordChannelType
DELETE /v1/calls/{uuid}/record    # stop every live recording of the call
GET    /v1/recordings             # Plivo envelope; filters call_uuid, from_number, to_number, limit, offset
GET    /v1/recordings/{id}
GET    /v1/recordings/{id}/stream # 302 to a short-lived S3 URL
DELETE /v1/recordings/{id}
```

- Asterisk records WAV on the bridge (`POST /bridges/{id}/record`); when it emits
  `RecordingFinished`, the API reads the file from `ASTERISK_RECORDING_DIR`
  (shared volume), uploads it to S3 as-is and closes the row.
- The Recording object is Plivo-shaped (`recording_id`, `call_uuid`,
  `recording_url`, `recording_format`, `recording_type`, `recording_duration_ms`,
  `recording_start_ms`/`recording_end_ms`, `add_time`, ...). `recording_url` is
  null until the file is stored.
- `recordChannelType=stereo` is rejected for now: a mixing bridge yields one
  mixed stream.
- The completion callback (`callbackUrl`) carries `CallUUID`, `RecordingID`,
  `RecordUrl`, `RecordingDuration`, `RecordingDurationMs` and
  `RecordingStartMs`/`RecordingEndMs`, signed with the account's callback secret.
- Recordings are kept until deleted (`DELETE /v1/recordings/{id}`); there is no
  retention job.
- Storage is S3 only (`S3_*` env): `S3_BUCKET` is required, so the API refuses
  to boot without it. Compose runs MinIO as the `s3` service for development.
- `<Record>` in the Answer XML records the whole session once the application
  leg is bridged. It must set `recordSession="true"` or
  `startOnDialAnswer="true"`; a bare `<Record>` (Plivo's voicemail-style caller
  recording) and a standalone `<Record>` are rejected.
  Honoured attributes: `maxLength` (time limit; default 60), and the outbound
  notifications `callbackUrl`/`callbackMethod` (final values when the file is
  ready) and `action`/`method` (Plivo's "initial request", sent once at start
  with `-1` durations; its returned XML is not executed).
  `timeout`, `finishOnKey`, and `playBeep` are parsed for validation but ignored,
  as Plivo ignores them for session recordings. `fileFormat` must be `wav`
  (mp3 is not supported) and `recordChannelType` must be `mono`.

## 6. Per-call `extraHeaders`

| Source            | Location                                                                            | Behaviour                                    |
| ----------------- | ----------------------------------------------------------------------------------- | -------------------------------------------- |
| Per-call override | `CreateCallDto.extraHeaders` (`apps/api/src/modules/calls/dto/calls.dto.ts`)        | Applies to this call only                    |
| Merge             | `CallMediaFactory.fromOutbound()` (`apps/api/src/modules/calls/call-media.ts`)      | `normalizeExtraHeaders(dto.extraHeaders)`    |
| Dial              | `buildAppDial()` (`apps/api/src/modules/calls/dial-string.ts`)                      | Emitted as `v(...,extraHeaders=…)`           |
| Inbound           | `CallEventsService.inbound()` (`apps/api/src/modules/calls/call-events.service.ts`) | None; inbound has no per-call `extraHeaders` |
| Transfer          | `CallsService.transfer()` (`apps/api/src/modules/calls/calls.service.ts`)           | None                                         |

Rules:

- Internal format is `key1=value1,key2=value2`.
- Plivo Answer responses and `<Stream>` accept `;` as the separator; normalize to
  `,` internally and back to `;` for the bot's `extra_headers`.
- Keys: `[A-Za-z0-9_.-]+`. Values must not contain `,`, `=`, or `;`. Max 512
  characters (matches Plivo's `<Stream extraHeaders>` limit). Reject control
  characters.
- Do not put `direction` in `extraHeaders`; it is a top-level dial parameter in
  `buildAppDial()` (`apps/api/src/modules/calls/dial-string.ts`).
- Precedence: **answer response > call DTO** (replace, not merge).

### 6.1 Per-call callback overrides

`CreateCallDto` carries `answerUrl`/`answerMethod`, `ringUrl`/`ringMethod`,
`hangupUrl`/`hangupMethod`, and `extraHeaders`, mirroring Plivo/Vobiz. The
service signs with the owning account's callback secret; there is no
`applicationId` or per-call secret. `CallMediaFactory`
(`apps/api/src/modules/calls/call-media.ts`) builds the session media; inbound
calls and transfers build it from the bound application. The per-call
`answerUrl`/`ringUrl`/`hangupUrl` callbacks are the only notification path.

`v()` encoding fix:

`chan_websocket` validates each name/value with `ast_uri_verify_encoded()`
(alphanumerics and `-_.+`, or `%XX`). `encodeURIComponent` leaves
`! ' ( ) * ~` literal, so the current dial string can be rejected:

```ts
const enc = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*~]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
```

Keep `+` encoded as `%2B` (otherwise the bot decodes it as a space).

## 7. Asterisk configuration

The API never writes or reloads Asterisk config. `websocket_client.conf` holds
only the stable `[edge]` section; every websocket application resolves through
it, and operator-managed sections may remain for manual dialing but are not
referenced by application rows.

```ini
[edge]
type = websocket_client
uri = ${MEDIA_EDGE_URI}
protocols = media
username = ${MEDIA_EDGE_USER}
password = ${MEDIA_EDGE_PASSWORD}
connection_type = per_call_config
connection_timeout = 3000
reconnect_interval = 500
reconnect_attempts = 5
tls_enabled = ${MEDIA_EDGE_TLS_ENABLED}
verify_server_cert = ${MEDIA_EDGE_VERIFY_CERT}
```

- Operators edit the file and reload `res_websocket_client.so` manually.
- Asterisk 22.10.1 lacks `enable_pingpongs`, `enable_tcp_keepalives`,
  `proxy_host`, and `write_timeout`; a later 22.12+/23 bump can add them.
- `connection_timeout` is in milliseconds.
- `v(grant=…,callId=…)` is appended to this URI as query parameters.

## 8. Edge service

New service: `apps/ws-edge` (Node + `ws`). Stateless except a per-call cache.

### 8.1 Resolution and grant creation

In `CallOriginationService.originateAppLeg()`
(`apps/api/src/modules/calls/call-origination.service.ts`), before
`ari.originate()`:

1. Determine the route (§3.1–§3.3).
2. SIP: no grant.
3. Edge: request the application's `answerUrl` with `answerMethod` (§5.2); the
   response wins for
   `contentType`, `bidirectional`, `keepCallAlive`, and `statusCallback*`;
   omitted fields fall back to the application defaults, then Plivo defaults;
   resolve `extraHeaders` precedence (§6); use `codec=ulaw`; insert a
   `media_grants` row.
4. Pass `grantId` and `codec` into `DialContext`.

Transfer (`CallsService.transfer()`,
`apps/api/src/modules/calls/calls.service.ts`) resolves the **target**
application the same way. If resolution fails, clear the pending transfer and
keep the current application.

Resolution errors are typed (`AnswerUrlError`). Inbound and outbound-answered
paths in `CallEventsService`
(`apps/api/src/modules/calls/call-events.service.ts`) finalize with
`source="answer_url"` (not `"app"`); the transfer path keeps the current
application and clears the pending transfer. The effective `extraHeaders` from
the response is passed to `buildAppDial`; `session.extraHeaders` keeps the
DTO/app value.

### 8.2 Listener

- `ws://0.0.0.0:8080/media` (or `wss://` behind TLS).
- Basic auth from `[edge]` (`MEDIA_EDGE_USER` / `MEDIA_EDGE_PASSWORD`).
- Accept the `media` subprotocol from Asterisk.

On connection:

1. Read `grant` and `callId` from the query string. `v()` is chan_websocket's
   URI-parameter option (`OPT_WS_URI_PARAM`), and `res_websocket_client`
   appends it to the `[edge]` URI as `?grant=…&callId=…`; it is not a channel
   variable.
2. Redeem the grant via `POST /internal/media-grants/{id}/redeem` with
   `x-edge-token`; verify `callId`.
3. Open the upstream WebSocket:
   - `uri` from the grant;
   - system TLS trust only; no `Authorization` header is sent to the bot;
   - **Plivo:** no subprotocol, no query parameters; `extraHeaders` goes in `start`;
   - **Opaque Asterisk:** forward the media and the non-`grant` query
     parameters (`callId`, `toNumber`, `fromNumber`, `gateway`, `direction`,
     `extraHeaders`).
4. Start relaying.

### 8.3 Asterisk control (edge-internal)

- Asterisk control frames (`MEDIA_START`, `MEDIA_XOFF`/`MEDIA_XON`, `DTMF_END`,
  `MEDIA_MARK_PROCESSED`) are consumed by the edge and translated into Plivo
  JSON for the bot. They never reach the bot as Asterisk events.
- Close both sides when either closes; map upstream failures to `1011`.

### 8.4 Plivo adapter

Asterisk → bot:

- `MEDIA_START` → send `start` (§5.3) once, then forward buffered media.
- Binary audio → `media` JSON; base64; `track: "inbound"`; increment `chunk`;
  `timestamp` = epoch ms.
- `DTMF_END` → `dtmf` JSON.
- `MEDIA_XOFF` / `MEDIA_XON` → pause/resume writing `playAudio` frames to
  Asterisk. These are edge→Asterisk flow control, not bot events.
- `MEDIA_MARK_PROCESSED` → `playedStream` with the correlation id as `name`.

Bot → Asterisk (JSON, because the dial sets `f(json)`):

- Commands: `{"command":"START_MEDIA_BUFFERING"}`,
  `{"command":"STOP_MEDIA_BUFFERING","correlation_id":"…"}`,
  `{"command":"MARK_MEDIA","correlation_id":"…"}`,
  `{"command":"FLUSH_MEDIA"}`, `{"command":"HANGUP"}`.
- `playAudio`:
  - ignore when the grant has `bidirectional=false` (Plivo unidirectional);
  - verify `media.contentType` and `media.sampleRate` against the grant after
    stripping `contentType` parameters (the stock serializer sends bare
    `audio/x-mulaw`); otherwise log and ignore;
  - decode base64;
  - on the first audio of a segment, send `START_MEDIA_BUFFERING`;
  - send binary frames, chunked to `MEDIA_START.optimal_frame_size` (or a
    multiple);
  - respect `MEDIA_XOFF`/`MEDIA_XON` with a bounded outbound queue
    (e.g. 2 s); on overflow drop oldest and increment a metric.
- `clearAudio`: send `FLUSH_MEDIA` (it clears Asterisk's queue and bulk state but
  emits no `MEDIA_XON`), clear the edge's `paused`/`playing` state and queue,
  reply `clearedAudio`.
- `checkpoint`: `STOP_MEDIA_BUFFERING` (flush the partial frame), then
  `MARK_MEDIA` with `correlation_id=name`; the next `playAudio` re-arms
  buffering.
- `sendDTMF`: call the internal API endpoint (§5.5).
- Unknown bot events: log and ignore.

Audio framing:

- Use `MEDIA_START.format` and `optimal_frame_size`.
- Plivo sends ~20 ms chunks; our `media` events should also be ~20 ms to keep
  `PlivoFrameSerializer` timing correct.

### 8.5 Lifecycle, `keepCallAlive`, status callbacks

- Bot WS open → `started` callback.
- Bot WS closes normally (`1000`) → `stopped` callback (`StatusReason:
"completed"`, `Duration` in seconds), and the Asterisk leg is closed. This is
  how a bot ends the call, whatever framework it uses.
- Bot WS connection fails → `failed` callback (`StatusReason:
"connection_failed"`), then close the Asterisk WS unless `keepCallAlive=true`.
- Asterisk WS closes normally (`1000`/`1001`) → the bot WS is closed
  immediately. This is a caller hangup or an API finalize.
- Asterisk WS closes abnormally (`1006`/`1011`) with `keepCallAlive=true` → the
  bot WS stays open for a 30 s reattach window, then closes. This covers a
  transient Asterisk reconnect.
- `keepCallAlive=false`: close the Asterisk WS on any bot close; Asterisk hangs
  up the app leg.
- A bot `hangup` event closes the Asterisk leg, not just the bot WS.
- Plivo has no `HANGUP` bot event. End the call by closing the bot WS
  (`auto_hang_up=False`); the relay closes the Asterisk leg on a normal close.
- Stream status callbacks use `statusCallbackMethod` (`POST`/`GET`), a 2 s
  timeout (`STATUS_TIMEOUT_MS`), one attempt, and include `CallUUID`,
  `StreamID`, `Event`, `Timestamp`, `From`, `To`, `Direction`, plus
  `StatusReason` on `failed` and `Duration` on `stopped`/`failed`. They carry
  the V3 signature headers (§5.2.1), signed with the secret from the grant.
- `hangupUrl` uses its own method field, a 5 s timeout, and up to 3 attempts
  with backoff; a 4xx other than 408/429 is not retried. It sends `From`, `To`,
  `RequestUUID`, `CallUUID`, `Direction`, `Event=Hangup`, `CallStatus`,
  `StartTime`, `AnswerTime`, `EndTime`, `Duration`, `BillDuration`,
  `HangupCauseCode`, `HangupCauseName`, and `HangupSource` (§5.2.1). Outbound
  calls also have `ringUrl` (`Event=Ring`, `SessionStart`); inbound calls do not
  (Plivo/Vobiz have no inbound ring URL). Both carry the same V3 signature
  headers, signed with the owning account's callback secret.

### 8.6 Limits

- Max message 65500 bytes (chan_websocket: exceeding it closes the WebSocket and hangs up the call; the edge caps at the same 65500).
- Bounded buffers with pause/resume backpressure; never unbounded queueing.
- Connect timeout 3 s; no short idle timeout (silence is normal).
- Respond to Asterisk pings; optional pings to the bot.
- Metrics: active connections, resolution latency, upstream failures, bytes,
  close codes, dropped frames. Log `callId`, `applicationId`, and host only;
  never credentials, full URLs, or `extra_headers` values.

### 8.7 Placement

| Option                            | Pros                                                                                         | Cons                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Separate `apps/ws-edge` (default) | Isolated failure domain; own limits; scales independently; can sit beside each Asterisk node | One more service, Dockerfile, healthcheck                                             |
| WS module inside `apps/api`       | No new deployment; reuses DB, grants, metrics                                                | Media relay shares the API process; API restart drops relays; API deploys carry media |

Use the separate service for production. The embedded variant is acceptable for
single-node/dev if it exposes the same `/media` path.

### 8.8 Edge URI

The canonical `[edge]` section is in §7. `MEDIA_EDGE_URI` defaults to
`ws://ws-edge:8080/media` in compose. For an external edge, use `wss://` and
`tls_enabled=yes`.

### 8.9 Reconnect

- Asterisk reconnects to `[edge]` per `reconnect_attempts`/`reconnect_interval`.
- The edge caches the redeemed grant for the call; a reconnect does not re-call
  the Answer URL. If the upstream bot connection is still open, the edge only
  reattaches the Asterisk side and does not resend `start`; a new upstream
  connection gets a new `streamId` and a fresh `start`.
- If the grant expired or the call ended, close `1011`; Asterisk's retries
  exhaust and the call ends.
- API shutdown: `CallLifecycleService.beforeApplicationShutdown()` stops new
  calls and finalizes live ones; the edge relay closes with the legs.
  `CallSweeperService.onApplicationBootstrap()` marks any rows left non-terminal
  by a hard kill as failed. A hard kill leaves the edge relay running until
  Asterisk closes.

## 9. Infrastructure

### 9.1 Compose

Add `ws-edge`:

```yaml
ws-edge:
  build:
    context: .
    dockerfile: apps/ws-edge/Dockerfile
  depends_on:
    api:
      condition: service_started
  environment:
    PORT: 8080
    API_INTERNAL_URL: http://api:3080
    MEDIA_EDGE_TOKEN: ${MEDIA_EDGE_TOKEN}
    MEDIA_EDGE_USER: ${MEDIA_EDGE_USER}
    MEDIA_EDGE_PASSWORD: ${MEDIA_EDGE_PASSWORD}
    WS_ALLOWED_HOSTS: ${WS_ALLOWED_HOSTS}
    ALLOW_INSECURE_WS: ${ALLOW_INSECURE_WS}
    MAX_MESSAGE_BYTES: 65500
    CONNECT_TIMEOUT_MS: 3000
  expose:
    - "8080"
```

- No public port; keep the edge on the compose network.
- `asterisk` starts independently; `[edge]` dials it by service name. Add
  `depends_on: ws-edge (service_started)` only for boot ordering.

### 9.2 Env

```
MEDIA_EDGE_URI=ws://ws-edge:8080/media
MEDIA_EDGE_TLS_ENABLED=no
MEDIA_EDGE_VERIFY_CERT=yes
MEDIA_EDGE_USER=asterisk
MEDIA_EDGE_PASSWORD=change-me-edge
MEDIA_EDGE_TOKEN=change-me-internal
MEDIA_EDGE_HEALTH_URL=http://ws-edge:8080/health
WS_CREDENTIAL_KEY=base64-32-bytes
SIGNUP_ENABLED=true
SIGNUP_RATE_LIMIT=5
SIGNUP_RATE_TTL_MS=3600000
WS_ALLOWED_HOSTS=bot.example.com,host.docker.internal
ALLOW_INSECURE_WS=false
ANSWER_URL_TIMEOUT_MS=5000
LOG_JSON=true
OUTBOUND_QUEUE_MS=2000
STATUS_TIMEOUT_MS=2000
```

Add `MEDIA_EDGE_URI`, `MEDIA_EDGE_USER`, `MEDIA_EDGE_PASSWORD`,
`MEDIA_EDGE_TLS_ENABLED`, `MEDIA_EDGE_VERIFY_CERT` to the `VARS` allowlist in
`asterisk/entrypoint.sh`.

### 9.3 Asterisk config

`asterisk/conf/websocket_client.conf`:

```ini
[edge]
... §7 ...
```

## 10. Security

### 10.1 Asterisk config

The API no longer writes or reloads Asterisk config. The `[edge]` section is
deployed once and operator-managed; any other sections are manual-only. Dynamic
URLs live in the database and the grant, not in Asterisk config, so there is no
config-injection surface.

### 10.2 SSRF

Asterisk no longer dials user URLs; the API validates them. Apply the same
policy to the `answerUrl` host and the Answer response URI:

- `wss://`/`https://` only in production.
- Reject userinfo and fragments.
- Resolve DNS at call time; use `ipaddr.js` range checks (private, loopback,
  link-local, multicast, reserved, unique-local) and unwrap IPv4-mapped, NAT64,
  and 6to4 addresses; deny unless the host matches `WS_ALLOWED_HOSTS`.
- The edge re-resolves and re-checks the upstream host immediately before
  connecting, using the same `WS_ALLOWED_HOSTS` and `ALLOW_INSECURE_WS` policy;
  the API check and the edge connect are separate steps.
- No redirects; pin/allowlist domains where DNS rebinding matters.
- TLS verification is always on; the media edge never accepts a self-signed or
  private-CA bot endpoint.

### 10.3 Secrets and grants

- Encrypt the owning account's callback secret in the media grant with
  AES-256-GCM using `WS_CREDENTIAL_KEY`; store `v1:<iv>:<tag>:<ciphertext>`.
- Decrypt only inside the API (grant redemption). Never return secrets from
  public endpoints.
- Grants are random, call-scoped, deleted on finalize with a 12 h safety
  expiry, and redeemable only with `MEDIA_EDGE_TOKEN`.
- The grant appears in the Asterisk dial string/URI; treat Asterisk logs as
  secret-bearing and do not enable verbose URI logging in production.
- Redact secrets, full URLs, and `extra_headers` values from logs.
- Every callback (Answer URL, ring, hangup, stream status) is signed with the
  V3 HMAC-SHA256 scheme (§5.2.1); require a secret in production.

### 10.4 Edge

- Basic auth from Asterisk plus an unguessable grant.
- Reject unknown/expired grants and `callId` mismatches.
- Cap connections, message size, and buffers per instance.
- Private network only; no public ingress.
- Do not trust `gateway`/number values; forward them, do not authorize on them.

## 11. Concurrency

- **Edge:** one relay connection per call; the edge multiplexes many calls, one
  adapter pipeline per connection. Scale horizontally behind a TCP load balancer
  or one edge per Asterisk node.
- Each bot connection gets its own `FastAPIWebsocketTransport` and serializer;
  `PlivoFrameSerializer` state (`streamId`, sequence, resamplers) is per call.
- A bot that cannot handle several connections is a bot-side limit; route
  applications to different URLs or instances.
- **SIP:** one `SIPTransport` handles one call; `max_concurrent_calls` is
  process-wide (default 2, then 486) and must be raised for more. Concurrency
  needs N connections + N transports. This is why SIP is not the default.

## 12. SIP applications

Not supported. There is no `targetType` and no PJSIP dial-string application:
the Answer URL must return a `<Response><Stream>` document, and the media leg
is always the edge WebSocket. A SIP target would be expressed in the Answer
URL's XML in a full Plivo/Vobiz engine, which this service does not implement.

## 13. Tests

```
pnpm test          # unit: API + ws-edge
pnpm test:e2e      # optional; needs a disposable E2E_DATABASE_URL
```

`pnpm test:e2e` truncates its database; never point it at the live stack.

### Unit

- `buildAppDial()`: sip → `answerUrl`; websocket → `WebSocket/edge` with
  `grant`, `ulaw`, `f(json)`.
- `v()` lands as query parameters on the `[edge]` URI, not channel variables.
- `v()` encoder: `! ' ( ) * ~` and `+` are percent-encoded.
- Application validation: defaults per field; `ws://`/`http://` rejected without
  `ALLOW_INSECURE_WS`; userinfo/fragment/control chars rejected; write-only
  secrets.
- Answer URL: form/query body and V3 signature; `extraHeaders` pairs as individual
  query parameters;
  Plivo field names; XML and JSON parsing; DTD/XXE rejection; timeout; 100 KB
  cap; missing `<Stream>`; invalid `contentType`.
- Header merge: response > DTO; `;` ↔ `,`; invalid keys/values rejected.
- Codec: bare and parameterised μ-law accepted; L16 rejected.
- SSRF: `ipaddr.js` ranges, IPv4-mapped, NAT64, 6to4, zone IDs.
- Application: `answerUrl` is required; `fallbackAnswerUrl`, `hangupUrl`, and
  `messageUrl` are validated URLs; no per-app secret.
- Grants: create, redeem, wrong `callId`, expiry, call-not-live, encryption.
- Messages: `X-SMS-Received` → `createdAt`; parts/encoding measured at send;
  report fields (`smsc`, `smscStatus`, `encoding`, `reportedAt`).
- Pagination: `limit`/`offset` clamping and the Plivo `meta` envelope.
- Logging: `X-Request-Id` echo/generate; JSON `requestId`.
- Shutdown: live calls finalized on `SIGTERM`; new calls return 503.
- Plivo adapter: `start` payload; `media` base64 round-trip; `playAudio`;
  `dtmf`; `clearAudio`/`clearedAudio`; `checkpoint` → `MARK_MEDIA` →
  `playedStream`; `sendDTMF` → API; `MEDIA_XOFF/XON`; `keepCallAlive`;
  status callbacks; 65500-byte edge cap.

### e2e (fake ARI + fake answer server + fake bot)

- `answerUrl` does **not** require any Asterisk config
  beyond the one `[edge]` section.
- Every websocket application dials `WebSocket/edge/...v(grant=…)`.
- Inbound `answerUrl` app resolves with `CallStatus=ringing` before the app leg.
- Outbound `answerUrl`: POSTs the expected form/signature and dials
  `WebSocket/edge/...v(grant=…)`.
- Answer URL 500/timeout/invalid → no app leg, call fails with
  `source=answer_url`.
- Plivo XML response is accepted; `extraHeaders` is converted and forwarded.
- A `PlivoFrameSerializer` bot receives `start`/`media` and its `playAudio` is
  heard by the fake ARI side.
- Per-call `extraHeaders` override reaches the dial string; inbound and
  transfers have no per-call `extraHeaders`.
- Transfer to an `answerUrl` app creates a new grant.
- Deleting/disabling an app stops edge resolution for new calls; in-flight
  relays continue.

### Live

1. Create an `answerUrl` app → call → stock
   `PlivoFrameSerializer` bot (with `auto_hang_up=False`); audio flows.
2. `answerUrl`: two calls return different URLs; both relay audio and
   `extra_headers` matches.
3. `answerUrl` change: next call uses the new URL; in-flight call is unaffected.
4. Plivo: DTMF from the caller arrives as `dtmf`; `sendDTMF` reaches an IVR on
   the GSM leg.
5. Plivo: `checkpoint` yields `playedStream` after the audio is heard.
6. Plivo: answer server down → call fails cleanly with no stale app leg.
7. Edge: kill the edge mid-call → Asterisk reconnects, edge reuses the grant,
   audio resumes. API `SIGTERM` drains live calls; a hard kill leaves the relay
   until Asterisk closes.
8. Concurrency: 10 simultaneous calls; edge CPU/memory stable; no message-size
   errors.
9. Injection attempt (credentials/URI with newline, `;`, `#`) → 400.

## 14. Risks and limits

| Risk                                                 | Mitigation                                                                          |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| SSRF from `answerUrl` or resolved URI                | `ipaddr.js` range checks, call-time DNS, allowlist, no redirects                    |
| Credentials at rest                                  | AES-256-GCM with `WS_CREDENTIAL_KEY`; write-only API fields                         |
| Answer server latency                                | 5 s timeout, resolve before originate, fail the call cleanly                        |
| Edge is a new SPOF                                   | Local edge, health checks, multiple replicas behind a TCP LB                        |
| Plivo translation CPU/latency                        | JSON + base64 only, no transcoding; keep edge near Asterisk; 20 ms frames           |
| Base64 overhead (~33%)                               | 160 B μ-law → ~214 B payload; well under 65500; ~50 events/s per call               |
| `PlivoFrameSerializer` auto hang-up calls Plivo REST | Document `auto_hang_up=False`; closing the socket ends the call                     |
| `sendDTMF` needs ARI                                 | API internal endpoint; keep ARI creds out of the edge                               |
| `clearAudio` cannot flush Asterisk's queued frames   | Best effort; ≤1 frame (20 ms) may still play                                        |
| `keepCallAlive` semantics                            | Normal close (1000/1001) ends the call; abnormal close keeps a 30 s reattach window |
| L16                                                  | Not supported; μ-law is the only codec                                              |
| Asterisk 22.10.1 lacks ping/proxy/write_timeout      | Bump to 22.12+/23 later and re-verify                                               |

## 15. File map

| File                                                        | Responsibility                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/database/src/schema/account.entity.ts`            | Accounts, token hash, encrypted callback secret, status                                                                                                                                                                                                                |
| `packages/database/src/schema/application.entity.ts`        | Application fields, callback URLs/methods                                                                                                                                                                                                                              |
| `packages/database/src/schema/media-grant.entity.ts`        | Grant table; `codec` check is `ulaw` only                                                                                                                                                                                                                              |
| `packages/database/src/schema/message.entity.ts`            | Message fidelity fields (`encoding`, `smsc`, `smsc_status`, `reported_at`)                                                                                                                                                                                             |
| `packages/database/migrations/`                             | `0013` gateway digest, `0014` drop `md5_cred`, `0015` message fidelity, `0016` media codec, `0019` callback defaults, `0020` fallback columns, `0021` Plivo/Vobiz application shape, `0022` drop `webhook_url`, `0023` drop outbox, `0024` accounts + tenant isolation |
| `apps/api/src/modules/applications/dto/applications.dto.ts` | Application validation; `answerUrl` required                                                                                                                                                                                                                           |
| `apps/api/src/modules/applications/applications.service.ts` | Create/update, callback field mapping                                                                                                                                                                                                                                  |
| `apps/api/src/modules/accounts/accounts.service.ts`         | Signup, credentials, token/callback rotation, close                                                                                                                                                                                                                    |
| `apps/api/src/common/guards/account-auth.guard.ts`          | HTTP Basic `auth_id:auth_token` guard                                                                                                                                                                                                                                  |
| `apps/api/src/modules/callbacks/callback-types.ts`          | Shared callback types                                                                                                                                                                                                                                                  |
| `apps/api/src/modules/callbacks/callback-format.ts`         | `callbackTime`, `encodeCallbackParams`                                                                                                                                                                                                                                 |
| `apps/api/src/modules/callbacks/callback-signer.ts`         | V3 signing                                                                                                                                                                                                                                                             |
| `apps/api/src/modules/callbacks/callbacks.service.ts`       | Answer request, notify, delivery/retry                                                                                                                                                                                                                                 |
| `apps/api/src/modules/callbacks/callbacks.module.ts`        | Named `callbacks` HTTP client; exports signer/service                                                                                                                                                                                                                  |
| `apps/api/src/modules/calls/call-origination.service.ts`    | `originateAppLeg()` (resolve + grant + ARI originate)                                                                                                                                                                                                                  |
| `apps/api/src/modules/calls/call-lifecycle.service.ts`      | State machine, watchdog, finalize, graceful drain                                                                                                                                                                                                                      |
| `apps/api/src/modules/calls/call-callbacks.service.ts`      | Ring/hangup form callbacks                                                                                                                                                                                                                                             |
| `apps/api/src/modules/calls/call-sweeper.service.ts`        | Boot + cron orphan sweeps                                                                                                                                                                                                                                              |
| `apps/api/src/modules/calls/call-events.service.ts`         | ARI events; `source=answer_url` on resolution failure                                                                                                                                                                                                                  |
| `apps/api/src/modules/calls/calls.service.ts`               | Create/transfer/hangup; outbound media per call                                                                                                                                                                                                                        |
| `apps/api/src/modules/calls/dial-string.ts`                 | `WebSocket/edge` dial string, μ-law, Asterisk-safe encoder                                                                                                                                                                                                             |
| `apps/api/src/modules/calls/answer-url.service.ts`          | Answer URL resolution                                                                                                                                                                                                                                                  |
| `apps/api/src/modules/calls/answer.ts`                      | Safe `<Stream>`/JSON parsing, no XXE                                                                                                                                                                                                                                   |
| `apps/api/src/modules/messages/messages.service.ts`         | Send/get/list + callback helpers                                                                                                                                                                                                                                       |
| `apps/api/src/modules/messages/message-events.service.ts`   | Announcements, delivery reports, inbound SMS                                                                                                                                                                                                                           |
| `apps/api/src/modules/messages/message-sweeper.service.ts`  | Stale queued SMS sweep                                                                                                                                                                                                                                                 |
| `apps/api/src/modules/messages/message-callback.ts`         | Plivo-style SMS callback payload                                                                                                                                                                                                                                       |
| `apps/api/src/modules/media-grants/*`                       | Grant create/redeem/cleanup                                                                                                                                                                                                                                            |
| `apps/api/src/common/logging/*`                             | `X-Request-Id`, JSON logger                                                                                                                                                                                                                                            |
| `packages/telephony-common/src/safe-url.ts`                 | `ipaddr.js` SSRF checks                                                                                                                                                                                                                                                |
| `apps/ws-edge/src/relay.ts`                                 | Media relay + Plivo adapter                                                                                                                                                                                                                                            |
| `apps/ws-edge/src/grants.ts`                                | Grant redeem/cache                                                                                                                                                                                                                                                     |
| `apps/ws-edge/src/http.ts`                                  | HTTP server, upgrade, health, shutdown                                                                                                                                                                                                                                 |
| `apps/ws-edge/src/log.ts`                                   | Edge logging                                                                                                                                                                                                                                                           |
| `apps/ws-edge/src/index.ts`                                 | Bootstrap only                                                                                                                                                                                                                                                         |
| `asterisk/conf/websocket_client.conf`                       | `[edge]` section                                                                                                                                                                                                                                                       |
| `asterisk/entrypoint.sh`                                    | `MEDIA_EDGE_*` env allowlist                                                                                                                                                                                                                                           |
| `docker-compose.yml`                                        | `api`, `ws-edge`, `asterisk`, `postgres`, `db-migrate`                                                                                                                                                                                                                 |
| `.env.example`                                              | `MEDIA_EDGE_*`, `WS_CREDENTIAL_KEY`, `SIGNUP_*`, `WS_ALLOWED_HOSTS`, `ALLOW_INSECURE_WS`, `ANSWER_URL_TIMEOUT_MS`, `LOG_JSON`                                                                                                                                          |
| `apps/api/test/unit.spec.ts`                                | Encoder, validation, merge, grants, adapter, SSRF, messages, drain                                                                                                                                                                                                     |
| `apps/api/test/flow.e2e-spec.ts`                            | Routes, `answerUrl`, grants, Plivo round-trip                                                                                                                                                                                                                          |
| `README.md`, `PLAN.md`                                      | Architecture, edge, Plivo parity, operations                                                                                                                                                                                                                           |

## 16. References

- Plivo Audio Streaming guide (`<Stream>`, `extraHeaders`, content types):
  https://www.plivo.com/docs/voice-agents/audio-streaming/concepts/audio-streaming-guide
- Plivo protocol reference (`start`/`media`/`playAudio`/`clearAudio`):
  https://www.plivo.com/docs/voice-agents/audio-streaming/concepts/audio-streaming-reference
- Plivo XML request parameters and response limits:
  https://www.plivo.com/docs/voice/xml/overview
- Pipecat Plivo serializer (8 kHz μ-law, auto hang-up):
  https://docs.pipecat.ai/api-reference/server/services/serializers/plivo
- Pipecat Plivo WebSocket integration (`parse_telephony_websocket`,
  `FastAPIWebsocketTransport`):
  https://docs.pipecat.ai/pipecat/telephony/plivo-websockets
- Pipecat FastAPI WebSocket transport:
  https://docs.pipecat.ai/api-reference/server/services/transport/fastapi-websocket
- Asterisk WebSocket channel (`v()`, `DTMF_END`, `MARK_MEDIA`, 65500 B):
  https://docs.asterisk.org/Configuration/Channel-Drivers/WebSocket/
- `res_websocket_client` options:
  https://docs.asterisk.org/Latest_API/API_Documentation/Module_Configuration/res_websocket_client/
- ARI channels (`/channels/{channelId}/dtmf`):
  https://docs.asterisk.org/Latest_API/API_Documentation/Asterisk_REST_Interface/Channels_REST_API/
