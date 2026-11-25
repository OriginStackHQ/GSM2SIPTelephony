# GSM2SIP Telephony (NestJS)

Programmable inbound/outbound voice + SMS on Asterisk 22.10.1 (LTS) and GSM2SIP numbers. The control
plane is **NestJS / TypeScript**.

```
GSM2SIP phone --SIP--> Asterisk 22.10.1 --ARI (HTTP+WS)--> NestJS control API --> Postgres
                          |  PJSIP Realtime (ps_* tables in the same Postgres)
                          +--> application endpoint (chan_websocket or PJSIP)
```

## Run (everything in Docker: Postgres 17, Asterisk, Node)

```
cp .env.example .env        # edit passwords + addresses
docker compose up --build
curl -H "X-API-Key: $API_KEY" localhost:3080/v1/gateways      # docs: http://localhost:3080/docs
```

No local Node install is required; the control API, tests and build all run in containers.

## Monorepo (pnpm + Turborepo)

The Node control plane lives in `apps/api` as the `@gsm2sip-telephony/api` workspace package;
`asterisk/` stays at the root as infrastructure.

```
pnpm install                                # install workspace dependencies
pnpm build                                  # turbo run build
pnpm typecheck
pnpm test                                   # unit tests
pnpm dev                                    # nest start --watch
pnpm format                                 # prettier --write .
pnpm format:check                           # prettier --check .
pnpm db:generate                            # drizzle-kit generate (packages/database)
pnpm db:migrate                             # apply pending migrations (run before dev)
pnpm db:studio                              # drizzle-kit studio
pnpm --filter @gsm2sip-telephony/api <script>     # run a package script directly
```

pnpm is pinned to the version in `packageManager` (12.8.1). The Drizzle schema,
client and migrations live in `packages/database` (`@gsm2sip-telephony/database`);
`apps/api` only imports them. Migrations are a release step: the compose
`db-migrate` service (or `pnpm db:migrate` locally) must run before the API — it
refuses to start against an un-migrated database. Compose builds `DATABASE_URL`
from the `POSTGRES_*` values used by the postgres image; for local Node
(`pnpm dev`, `db:*`) set `DATABASE_URL` in `.env` yourself. Keep
`POSTGRES_PASSWORD` URL-safe or URL-encode it: it is interpolated into
`DATABASE_URL`, so raw `@ : / # %` break the DSN. `API_KEY` and
`WEBHOOK_SECRET` must be at least 16 characters, and `WS_CREDENTIAL_KEY` at
least 32, or the API refuses to boot; in production `ARI_PASSWORD` is required
too.

Live call state lives in memory, so on boot the API marks calls left
`queued`/`ringing`/`in-progress` as `failed`. This assumes a single API
instance: with multiple replicas or rolling deploys, a new instance will fail
calls still owned by a live one, so run one instance until state is shared.

Both packages are ESM (`"type": "module"`, `module`/`moduleResolution: "nodenext"`),
so relative imports use explicit `.js` extensions. NestJS 12 and its modules are
ESM-only; local development therefore needs Node.js **>=22.12** (the Docker images
use `node:22-alpine`). Tests run with **Vitest**.

Swagger UI is at **http://localhost:3080/docs** (schema: `/docs-json`). Click **Authorize** and enter
your `API_KEY` once — every `/v1/*` operation then sends `X-API-Key` from "Try it out". `GET /` and `/health` stay public:
the root returns a small JSON landing payload (`{name,status,docs,health,api}`) and `/health` returns 503 unless
Postgres, ARI REST, the ARI event WebSocket, the media edge (when `MEDIA_EDGE_HEALTH_URL` is set) and the
outbox relay are healthy.

Every response carries `X-Request-Id` (a valid inbound value is echoed). Logs are structured JSON by default,
including `requestId` and, on `/v1/calls/:uuid` and `/v1/messages/:uuid`, `callId`/`messageId`; set
`LOG_JSON=false` for human-readable logs. On `SIGTERM` the API stops accepting new calls and hangs up live
ones cleanly instead of leaving them for the next boot to mark failed.
Quick start:

```
POST /v1/gateways      {"name":"gsm-1","sipUser":"1001","sipPassword":"<12+ chars>"}
POST /v1/applications  {"name":"bot","targetType":"websocket","answerUrl":"http://host.docker.internal:7860/answer","extraHeaders":"customerId=12345,language=es"}
POST /v1/numbers       {"msisdn":"+919876543210","gatewayId":"<id>","applicationId":"<id>"}
POST /v1/calls         {"fromNumber":"+919876543210","toNumber":"+14155550100","applicationId":"<id>"}
POST /v1/messages      {"fromNumber":"+919876543210","toNumber":"+14155550100","text":"hi","applicationId":"<id>"}
```

WebSocket applications get a generated `callbackSecret` in the create response (shown once); SIP applications must supply one (32–128 characters). The secret signs Answer URL and callback requests with `X-GSM2SIP-Signature-V3`.

numbers are also auto-created from the gateway's `X-GW-Number-N` announcement after it registers.
Webhooks go to the application's `webhookUrl`, signed with HMAC-SHA256 in
`X-GSM2SIP-Signature`. Calls: `call.initiated`, `call.ringing`, `call.answered`,
`call.completed`, `call.busy`, `call.no-answer`, `call.failed`, `call.cancelled`
(a terminal call emits exactly one of the five terminal events).
Outbound `call.ringing` fires when Asterisk accepts the originate (this gateway sends
no SIP `180`); inbound uses the real ARI `Ring` state.
SMS: `message.initiated`, `message.sent`, `message.submitted`, `message.delivered`,
`message.undelivered`, `message.failed`, `message.received`. The payload is
`{id, event, at, data}`, where `data` uses the same fields as the REST API
and `id` is repeated in `X-GSM2SIP-Event-Id` (one id per event, reused by retries). Each
event is written to the `nest_outbox` table in the same transaction as the call/message row,
so a restart does not lose it. The relay retries with backoff on network errors, 5xx, 408 and
429; other 4xx responses are not retried, and an event that exhausts its 3 attempts is kept in
`nest_outbox.dead_letters`. A daily job prunes `nest_outbox.inbox` after 30 days and dead
letters after 14 days (`OUTBOX_INBOX_RETENTION_DAYS`, `OUTBOX_DEAD_LETTER_RETENTION_DAYS`).

SMS events also go to the application's `messageUrl` (when set) as Plivo-style
form/query parameters (`From`, `To`, `MessageUUID`, `Type`, `Direction`, `Status`,
`Text` inbound, `Units` outbound, `Event`), signed with the V3 headers and the
application's `callbackSecret`; see `docs/README.md` §5.2.2.

Point the GSM2SIP app at: server = this host, user = `sipUser`, password = `sipPassword`.

## Bot context (Plivo-compatible)

The application's `extraHeaders` (and the optional per-call override on `POST /v1/calls`) uses
Plivo's `key1=value1,key2=value2` format. The Answer URL request carries it in the query
string (`?ExtraHeaders=...`), and the application leg receives it as the `extraHeaders`
variable; chan_websocket appends it to the media WebSocket query string, e.g.
`?callId=...&extraHeaders=agentType%3Dsales`. Plivo's own Start Stream payload calls this
field `extraHeaders` too, so the bot reads the same key on either platform.

Every application leg also carries `callId`, `toNumber`, `fromNumber`, and `gateway`
(the `PJSIP/<endpoint>` the call arrived on); chan_websocket exposes each `v()` pair as a
media WebSocket query parameter.

### Large context (e-commerce, CRM, ...)

`extraHeaders` is capped at **512 characters** by the API — matching Plivo's
`<Stream extraHeaders>` limit — so it is for **small metadata only**. Do not send orders,
addresses, carts, or any large/PII payload through it (the value appears in Asterisk and
Plivo logs).

Recommended pattern (matches Pipecat/Plivo guidance): pass an identifier and let the bot
fetch the full context from your own API before the LLM starts.

```
e-commerce backend --POST /v1/calls (extraHeaders=customerId=...)--> control plane
                                                                           |
                                                                     media WebSocket
                                                                           v
                                                                         bot --GET /internal/customer/{id}/context--> e-commerce API
```

```jsonc
// POST /v1/calls
{
  "fromNumber": "+919876543210",
  "toNumber": "+14155550100",
  "applicationId": "<id>",
  "extraHeaders": "customerId=12345", // or a short-lived signed token
}
```

- **Outbound**: the bot reads `customerId` (or the token) from its `extraHeaders` media
  WebSocket parameter, then fetches the full context asynchronously (`httpx.AsyncClient` etc.).
- **Inbound**: the bot uses `fromNumber` / `callId` (already in the dial variables) to look
  the customer up.
- **Security**: prefer a short-lived signed token over a raw id; protect the internal
  context API with a shared secret or private networking; keep PII out of the phone leg.
- **Latency**: fetch concurrently/async before the first turn; the media stream is already up.

## Tests

```
pnpm install
pnpm test          # unit tests (API + ws-edge)
pnpm test:e2e      # optional: needs a disposable E2E_DATABASE_URL
```

`pnpm test:e2e` truncates its database, so point `E2E_DATABASE_URL` at a disposable Postgres —
never at the live stack's database. The e2e suite boots the full `AppModule` against real
Postgres and a **fake ARI server** (provisioning + re-provisioning,
inbound/outbound/transfer/hangup, SMS in/out/reports/dedupe, rebinding, auth, stale-SMS sweep).

## Verification

Use the live API for end-to-end checks: `GET /health`, then `X-API-Key` requests against
`http://127.0.0.1:3080` (or the `api-testing` MCP). The API refuses to start against an
un-migrated database.

The live stack adds Asterisk 22.10.1 + a GSM2SIP gateway: PJSIP Realtime provisions endpoints
(auth/aor, identified by SIP username), inbound and outbound calls connect and carry media, SMS is
sent/received with delivery reports, and deleting a gateway removes its `ps_*` rows.

## Known limits

- Gateways are identified by **SIP username** (`identify_by=username` on the provisioned endpoint): the app puts its SIP user in the `From` user part of every request, including SMS and delivery reports, so several phones behind one NAT/Docker bridge work and there is nothing per gateway to match or keep in sync. This is identification, not authentication — the endpoint still authenticates its SIP password — so the gateway belongs on a trusted network (it already uses untrusted-transport UDP for signalling).
- Live-call state is in memory; a control restart marks in-flight calls `failed`.
- `gateways.sip_password_digest` stores only the HA1; the plaintext SIP password is never persisted server-side.
- `websocket` applications use the stable `[edge]` section; other sections in `websocket_client.conf` are for manual dialing only.
- Docker Desktop on Windows NATs UDP/RTP; a phone on the LAN may need host networking or a Linux host for audio.
