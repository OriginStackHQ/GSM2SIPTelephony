# GSM2SIP Telephony (NestJS)

Programmable inbound/outbound voice + SMS on Asterisk 22.10.1 (LTS) and GSM2SIP numbers. The control
plane is **NestJS / TypeScript**.

```
GSM2SIP phone --SIP--> Asterisk 22.10.1 --ARI (HTTP+WS)--> NestJS control API --> Postgres
                          |  PJSIP Realtime (ps_* tables in the same Postgres)
                          +--> application endpoint (chan_websocket or PJSIP)
```

## Documentation

- [`docs/api/README.md`](docs/api/README.md) — REST API reference: resources, webhooks/callbacks, XML verbs
- [`docs/README.md`](docs/README.md) — architecture and operations (media edge, Plivo parity, security)
- Swagger UI at `http://localhost:3080/docs` (schema at `/docs-json`)

## Run (everything in Docker: Postgres 17, Asterisk, Node)

```
cp .env.example .env        # edit passwords + addresses
docker compose up --build
# Sign up once; the response has authId, authToken and callbackSecret (shown once).
curl -X POST localhost:3080/v1/accounts -H 'Content-Type: application/json' -d '{"name":"Acme","email":"ops@acme.test"}'
curl -u "$AUTH_ID:$AUTH_TOKEN" localhost:3080/v1/gateways     # docs: http://localhost:3080/docs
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
`DATABASE_URL`, so raw `@ : / # %` break the DSN. `WS_CREDENTIAL_KEY` must be at
least 32 characters, or the API refuses to boot; in production `ARI_PASSWORD` is
required too. Credentials are per account: each account gets its own
`authId`/`authToken` from `POST /v1/accounts`.

Live call state lives in memory, so on boot the API marks calls left
`queued`/`ringing`/`in-progress` as `failed`. This assumes a single API
instance: with multiple replicas or rolling deploys, a new instance will fail
calls still owned by a live one, so run one instance until state is shared.

Both packages are ESM (`"type": "module"`, `module`/`moduleResolution: "nodenext"`),
so relative imports use explicit `.js` extensions. NestJS 12 and its modules are
ESM-only; local development therefore needs Node.js **>=22.12** (the Docker images
use `node:22-alpine`). Tests run with **Vitest**.

Swagger UI is at **http://localhost:3080/docs** (schema: `/docs-json`). Click **Authorize**, enter
your account's `authId` as the username and `authToken` as the password — every `/v1/*` operation then
uses HTTP Basic from "Try it out". `GET /`, `/health` and `POST /v1/accounts` stay public:
the root returns a small JSON landing payload (`{name,status,docs,health,api}`) and `/health` returns 503 unless
Postgres, ARI REST, the ARI event WebSocket, and the media edge (when `MEDIA_EDGE_HEALTH_URL` is set) are healthy.

Every response carries `X-Request-Id` (a valid inbound value is echoed). Logs are structured JSON by default,
including `requestId` and, on `/v1/calls/:uuid` and `/v1/messages/:uuid`, `callId`/`messageId`; set
`LOG_JSON=false` for human-readable logs. On `SIGTERM` the API stops accepting new calls and hangs up live
ones cleanly instead of leaving them for the next boot to mark failed.
Quick start:

```
POST /v1/gateways      {"name":"gsm-1","sipUser":"1001","sipPassword":"<12+ chars>"}
POST /v1/applications  {"name":"bot","answerUrl":"http://host.docker.internal:7860/answer"}
POST /v1/numbers       {"msisdn":"+919876543210","gatewayId":"<id>","applicationId":"<id>"}
POST /v1/calls         {"fromNumber":"+919876543210","toNumber":"+14155550100","answerUrl":"https://bot.example.com/answer"}
POST /v1/messages      {"fromNumber":"+919876543210","toNumber":"+14155550100","text":"hi","applicationId":"<id>"}
```

Applications are Plivo/Vobiz-shaped: `answerUrl` is required, `hangupUrl` defaults to it, and `fallbackAnswerUrl` is used when the primary is unreachable or returns invalid XML. There is no `targetType` or per-application secret. Each account's callback secret (returned at signup) signs Answer URL and callback requests with `X-GSM2SIP-Signature-V3`.

numbers are also auto-created from the gateway's `X-GW-Number-N` announcement after it registers.
Call notifications use the Plivo/Vobiz callback URLs: `answerUrl` (required),
`ringUrl` (outbound only), and `hangupUrl` (defaults to `answerUrl`), all signed
with `X-GSM2SIP-Signature-V3`. Outbound `ringUrl` fires when Asterisk accepts the
originate (this gateway sends no SIP `180`); inbound uses the real ARI `Ring`
state. See `docs/README.md` §5.2.

SMS events go to the message's `messageUrl` (per-send override) or the
application's `messageUrl` (when set) as Plivo-style
form/query parameters (`From`, `To`, `MessageUUID`, `Type`, `Direction`, `Status`,
`Text` inbound, `Units` outbound, `Event`), signed with the V3 headers and the
account's callback secret; see `docs/README.md` §5.2.2.

Point the GSM2SIP app at: server = this host, user = `sipUser`, password = `sipPassword`.

## `extraHeaders` (Plivo-compatible)

Per-call `extraHeaders` on `POST /v1/calls` uses Plivo's `key1=value1,key2=value2`
format. The Answer URL request carries each pair as its own query parameter
(`?customerId=12345&language=es`), directly readable by a Plivo-shaped answer
server; keys that collide with callback fields are dropped. The bot appends the
same pairs to its media WebSocket URL as individual query parameters. The stack
also sends them as `extra_headers` in the Plivo `start` event.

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
  "answerUrl": "https://bot.example.com/answer",
  "extraHeaders": "customerId=12345", // or a short-lived signed token
}
```

- **Outbound**: the bot reads `customerId` (or the token) from the media WebSocket URL
  parameters (the `extraHeaders` pairs), then fetches the full context
  asynchronously (`httpx.AsyncClient` etc.).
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

Use the live API for end-to-end checks: `GET /health`, then HTTP Basic requests
(`-u "$AUTH_ID:$AUTH_TOKEN"`) against `http://127.0.0.1:3080` (or the
`api-testing` MCP). The API refuses to start against an un-migrated database.

The live stack adds Asterisk 22.10.1 + a GSM2SIP gateway: PJSIP Realtime provisions endpoints
(auth/aor, identified by SIP username), inbound and outbound calls connect and carry media, SMS is
sent/received with delivery reports, and deleting a gateway removes its `ps_*` rows.

## Known limits

- Gateways are identified by **SIP username** (`identify_by=username` on the provisioned endpoint): the app puts its SIP user in the `From` user part of every request, including SMS and delivery reports, so several phones behind one NAT/Docker bridge work and there is nothing per gateway to match or keep in sync. This is identification, not authentication — the endpoint still authenticates its SIP password — so the gateway belongs on a trusted network (it already uses untrusted-transport UDP for signalling).
- Live-call state is in memory; a control restart marks in-flight calls `failed`.
- `gateways.sip_password_digest` stores only the HA1; the plaintext SIP password is never persisted server-side.
- `websocket` applications use the stable `[edge]` section; other sections in `websocket_client.conf` are for manual dialing only.
- Docker Desktop on Windows NATs UDP/RTP; a phone on the LAN may need host networking or a Linux host for audio.
