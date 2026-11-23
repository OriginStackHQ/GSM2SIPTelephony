# GSM2SIP Telephony Layer — Plan

Self-hosted telephony layer that turns a **GSM2SIP** gateway and its numbers into
programmable **inbound / outbound voice and SMS** endpoints, built on
**Asterisk 22.10.1 (LTS)** and **GSM2SIP** only.

No AI, no Pipecat, no bot code in this repository. The telephony layer terminates
SIP/RTP, routes calls, originates calls, and hands media to a pluggable
application endpoint (WebSocket or SIP).

---

## 1. Goal

Reproduce the useful part of a Plivo/Twilio-style platform locally:

- One or more GSM2SIP devices register to Asterisk.
- Each phone number can be bound to an "application".
- Inbound calls to a number are routed to that number's application.
- Outbound calls are placed through a chosen number.
- SMS is sent and received over SIP `MESSAGE`.
- Gateways, numbers, applications and bindings are managed at runtime — no
  copy-paste of `.conf` blocks per device, no service restart.

---

## 2. Scope

### In scope

| Area                 | Deliverable                                                |
| -------------------- | ---------------------------------------------------------- |
| SIP registrar        | Asterisk `res_pjsip` accepts GSM2SIP REGISTER              |
| Gateway provisioning | Dynamic endpoints via PJSIP Realtime (DB), not conf blocks |
| Inbound voice        | number → application routing (per-number application)      |
| Outbound voice       | Application → number originate with number selection       |
| SMS                  | Inbound/outbound SIP `MESSAGE`                             |
| Control plane        | Thin HTTP API for numbers, applications, calls, messages   |
| Persistence          | DB for config, bindings, call/message records              |
| Records              | CDR/call metadata and delivery status                      |

### Out of scope (separate systems)

- Pipecat pipelines, LLM/STT/TTS, Pipecat Cloud.
- The Android app itself (this layer only relies on its SIP contract).
- Real Plivo/Twilio migration.
- Billing, multi-tenant accounts, number purchase.
- Media/AI processing beyond bridging to an application endpoint.

---

## 3. Topology

```
              Number 0                 Number 1
                |                        |
                +------ GSM2SIP ---------+
                           |
                    PJSIP REGISTER / INVITE
                           |
                    +------v--------------------------+
                    |       Asterisk 22.10.1          |
                    |  registrar | routing | media    |
                    |                                 |
                    |  inbound : number -> application |
                    |  outbound: application -> number |
                    |  SMS     : MESSAGE <-> app      |
                    +------+--------------------------+
                           |
                application endpoint (pluggable)
                  - WebSocket (chan_websocket)
                  - SIP URI (softphone / trunk)
                           ^
                           |  ARI (REST + event websocket)
                    control API (NestJS)
                      numbers | applications | routes
                      calls   | messages     | webhooks
```

A GSM2SIP device is **one SIP UA** (one `server`/`user`/`pass`) regardless of how
many numbers it holds. The number is selected per call by the gateway headers, not by a
separate registration.

---

## 4. Core decisions

| Decision                   | Choice                                             | Reason                                      |
| -------------------------- | -------------------------------------------------- | ------------------------------------------- |
| SIP/media engine           | Asterisk 22.10.1 LTS (pin; `ASTERISK_TAG`)         | `chan_websocket`, PJSIP registrar, SMS      |
| Transport to gateway       | PJSIP `transport-udp:5060`                         | Matches GSM2SIP defaults                    |
| Codecs                     | `g722` (16 kHz) + `alaw`                           | Gateway offers G.722; wideband preserved    |
| Gateway model              | One endpoint per **device**                        | App registers once; numbers are headers     |
| Number selection (out)     | `X-GSM-From`                                       | App requirement                             |
| Number identification (in) | `X-GSM-To`                                         | `X-GSM-From` is the human caller            |
| Dynamic provisioning       | PJSIP Realtime + ARI module reload                 | No conf editing per device                  |
| Number → application       | Postgres lookup at call time                       | No reload, Plivo "number→app" model         |
| Call control               | ARI (Stasis app `gsm2sip`) only                    | One engine; no AMI                          |
| Application target         | Pluggable (WebSocket or SIP)                       | Keep bot out of this repo                   |
| Config storage             | Postgres (Drizzle ORM)                             | Already used by the wider project           |
| Control API                | Node.js 22 (>=22.12) + NestJS 12 (ESM, TypeScript) | Typed, ARI-native, Swagger at `/docs`       |
| Config access              | `ConfigService<AppConfig, true>`                   | Typed `get(..., { infer: true })`, no casts |

### Gateway SIP contract (from the app)

- REGISTER: digest auth, `user`/`pass`, re-register before expiry.
- Server → gateway INVITE **must** carry both `X-GSM-From` and `X-GSM-To`,
  otherwise the app replies `488` (`CallOrchestrator.kt`).
- Numbers must be strict `+E.164`.
- Outbound: `X-GSM-From` selects the number; `X-GSM-To` is the destination.
- Inbound: `X-GSM-To` is the number that was dialled; `X-GSM-From` is the caller.

---

## 5. Object model

| Object          | Meaning                             | Example                                  |
| --------------- | ----------------------------------- | ---------------------------------------- |
| **Gateway**     | A GSM2SIP device                    | `gsm-1`, SIP user `1001`                 |
| **Number**      | A MSISDN on a gateway               | `+919876543210`                          |
| **Application** | A routing target                    | `apps/ivr`, `apps/support`               |
| **Route**       | Authorization: application ↔ number | `apps/support → +91…210 (outbound)`      |
| **Call**        | One call record                     | uuid, direction, numbers, status         |
| **Message**     | One SMS record                      | uuid, fromNumber, toNumber, body, status |

A number has exactly one active application (Plivo-style). Switching the
application is a row update and applies to the next call; calls in progress keep
their application.

---

## 6. Flows

### 6.1 Registration

```
GSM2SIP  --REGISTER(1001)-->  Asterisk
Asterisk --401 + nonce------> GSM2SIP
GSM2SIP  --REGISTER(auth)---> Asterisk
Asterisk --200 OK-----------> GSM2SIP        (contact stored in ps_contacts)
```

Endpoint/auth/aor come from Realtime (`ps_endpoints`, `ps_auths`, `ps_aors`).
`qualify_frequency=30` keeps reachability visible.

### 6.2 Inbound call

```
caller -> number -> GSM2SIP --INVITE (X-GSM-To=number, X-GSM-From=caller)--> Asterisk
Asterisk [from-gsm]:
  read X-GSM-To / X-GSM-From / endpoint from the channel
  Stasis(gsm2sip, inbound, number, caller, gateway)
control API (ARI):
  number -> application lookup in Postgres        ; no reload
  originate the application leg, ring the caller
  answer + create a mixing bridge when the app leg answers
```

Dialplan (actual, `asterisk/conf/extensions.conf`):

```
[from-gsm]
exten => _[+0-9].,1,Set(toNumber=${PJSIP_HEADER(read,X-GSM-To)})
 same => n,Set(fromNumber=${PJSIP_HEADER(read,X-GSM-From)})
 same => n,Stasis(gsm2sip,inbound,${toNumber},${fromNumber},${CHANNEL(endpoint)})
 same => n,Hangup()
```

### 6.3 Outbound call

```
API -> ARI POST /channels
     Channel = PJSIP/<E164>@<gateway.sipUser>
     Variables: X-GSM-From=<number>, X-GSM-To=<E164>, extraHeaders
GSM2SIP dials the GSM number
```

The API enforces which application may use which number (route table) before
originating.

### 6.4 SMS

```
inbound : GSM2SIP --MESSAGE--> Asterisk [sms-sink] -> ARI TextMessageReceived -> API
outbound: API -> ARI PUT /endpoints/sendMessage -> MESSAGE with X-SMS-* variables
```

Inbound SMS arrives through the endpoint subscription (`endpoint:PJSIP/<gateway.sipUser>`)
and is de-duplicated on the message's `fromNumber`, `toNumber` and `body`; no per-device
`message_context` is needed.

### 6.5 Bot dial string

```
websocket: WebSocket/<targetUri>/c(slin16)v(callId=<uuid>,toNumber=<E164>,fromNumber=<E164>,gateway=PJSIP/<endpoint>[,extraHeaders=<k=v,...>])
sip      : <targetUri> verbatim
```

chan_websocket exposes each `v()` pair as a media WebSocket query parameter, so the bot
reads `callId`, `toNumber`, `fromNumber`, `gateway` and `extraHeaders`.

---

## 7. Dynamic provisioning

### Realtime tables

- `ps_aors`
- `ps_auths`
- `ps_endpoints`
- `ps_contacts` (managed by Asterisk)

Adding a gateway = insert rows + reload the `res_pjsip` modules over ARI. No
daemon restart. The endpoint is provisioned with `identify_by='username'`: the
app sends its SIP user in the `From` user part of every request (REGISTER,
INVITE, SMS and delivery reports), so a request belongs to its endpoint without
any address matching.

### Runtime routing (Postgres, read per call)

```
numbers.msisdn        -> numbers.application_id -> applications.target_type/target_uri
routes(application_id, msisdn, direction)       -> outbound authorization
```

These rows are read by the control API at call time; changing them needs
**no reload** (M6). The dialplan does no lookup: `from-gsm` hands the call to
`Stasis(gsm2sip, ...)` and the control API performs the routing.

---

## 8. Control API

Plivo-shaped, minimal. `X-API-Key` required except on `/health`; JSON and
TypeScript use camelCase, DB columns snake_case; OpenAPI at `/docs`.

```
GET    /health                        {status, db, ari, ariEvents}

POST   /v1/gateways                   {name, sipUser, sipPassword}
GET    /v1/gateways
GET    /v1/gateways/{id}
PATCH  /v1/gateways/{id}              {sipPassword?, enabled?}
DELETE /v1/gateways/{id}

POST   /v1/numbers                    {msisdn, gatewayId, applicationId?}
GET    /v1/numbers?gatewayId=
GET    /v1/numbers/{msisdn}
PATCH  /v1/numbers/{msisdn}           {applicationId?|null, enabled?}
DELETE /v1/numbers/{msisdn}

POST   /v1/applications               {name, targetType, targetUri, webhookUrl?, extraHeaders?}
GET    /v1/applications
GET    /v1/applications/{id}
PATCH  /v1/applications/{id}
DELETE /v1/applications/{id}
GET    /v1/applications/{id}/routes
POST   /v1/applications/{id}/routes   {msisdn, direction}
DELETE /v1/applications/{id}/routes?msisdn=&direction=

POST   /v1/calls                      {fromNumber, toNumber, applicationId, extraHeaders?}
GET    /v1/calls?limit=&status=
GET    /v1/calls/{uuid}
POST   /v1/calls/{uuid}               {action: "hangup" | "transfer", applicationId?}

POST   /v1/messages                   {fromNumber, toNumber, text, applicationId?}
GET    /v1/messages?direction=&limit=
GET    /v1/messages/{uuid}
```

Webhooks: calls `call.initiated`, `call.ringing`, `call.answered`, `call.completed`,
`call.busy`, `call.no-answer`, `call.failed`, `call.cancelled`; SMS `message.initiated`,
`message.sent`, `message.submitted`, `message.delivered`, `message.undelivered`,
`message.failed`, `message.received` (HMAC-SHA256 in `X-GSM2SIP-Signature`, 3 attempts
with backoff).

---

## 9. Data model

```
gateways(id, name, sip_user, sip_password, enabled,
         device_info jsonb, last_announced_at, created_at, updated_at)
numbers(msisdn, gateway_id, application_id, enabled, created_at, updated_at)
applications(id, name, target_type, target_uri, webhook_url, extra_headers,
             enabled, created_at, updated_at)
routes(application_id, msisdn, direction)        -- authorization (inbound|outbound|both)
calls(uuid, direction, from_number, to_number, number, gateway_id, application_id,
      status, hangup_cause, hangup_source, started_at, answered_at, ended_at)
messages(uuid, direction, from_number, to_number, body, status, parts, error, gateway_id,
         application_id, created_at, updated_at)
```

Schema and migrations live in `packages/database/` (`src/schema/`, `migrations/`),
consumed by the API as `@gsm2sip-telephony/database`. `gateways` maps to the
`ps_*` rows; the rest are application data. `numbers.msisdn` is constrained to
strict `+E.164`.

---

## 10. Repository layout

```
GSM2SIPTelephony/
  PLAN.md
  package.json                    # pnpm workspace root + Turborepo scripts
  pnpm-workspace.yaml             # apps/* and packages/*
  turbo.json                      # build/typecheck/test pipeline
  .npmrc
  .env.example
  docker-compose.yml              # postgres, asterisk, api + test profile
  asterisk/
    Dockerfile
    entrypoint.sh                   # envsubst templates -> /etc/asterisk, then exec asterisk
    conf/                         # pjsip, extensions, ari, http, modules, ...
  apps/
    api/
      Dockerfile                  # pnpm workspace-aware multi-stage build
      package.json                # @gsm2sip-telephony/api
      src/
        main.ts                   # bootstrap, validation, swagger
        app.module.ts
        config/configuration.ts   # typed AppConfig
        database/                 # Nest DatabaseModule (pool + migration check)
        common/                   # API-key guard, shared utils
        modules/
          ari/                    # REST client + event websocket
          gateways/ numbers/ applications/
          calls/                  # sessions, lifecycle, dial strings
          messages/               # SMS headers + delivery reports
          provisioning/           # PJSIP Realtime rows
          webhooks/ retention/ health/
      test/
        unit.spec.ts
        flow.e2e-spec.ts          # real Postgres + FakeAri
        support/fake-ari.ts       # mirrors the Asterisk ARI contract
  packages/
    database/                     # @gsm2sip-telephony/database
      drizzle.config.ts
      migrations/                 # SQL migrations (drizzle-kit generate)
      src/
        client.ts                 # createPool/createDb (pg + drizzle-orm)
        migrate.ts                # advisory-locked migration runner
        migrate-cli.ts            # one-shot migration entrypoint (compose db-migrate)
        schema/                   # drizzle tables + types (control + Asterisk ps_*)
      package.json
```

### Container startup

- `asterisk/entrypoint.sh` keeps secrets and addresses out of the repo: it
  renders every `asterisk/conf/*.conf` template from `/etc/asterisk-templates/`
  into `/etc/asterisk/` with `envsubst`, substituting only an explicit
  allowlist (`ASTERISK_EXTERNAL_ADDRESS`, `ARI_USER`/`ARI_PASSWORD`,
  `POSTGRES_HOST`/`POSTGRES_USER`/`POSTGRES_PASSWORD`/`POSTGRES_DB`,
  `BOT_WS_URI`/`BOT_WS_USER`/`BOT_WS_PASSWORD`/`BOT_WS_TLS_ENABLED`). It then
  `exec`s `asterisk -f -vvv`, so Asterisk is PID 1
  and gets container signals/shutdown.
- `api` is a multi-stage Node image (build with dev deps, ship the API `dist/`
  plus the `packages/database` `dist/` + `migrations/` with production deps)
  that runs `node dist/main.js`; Drizzle migrations are applied by the
  one-shot `db-migrate` compose service before Asterisk and the API start
  (the API only verifies the journal and never runs DDL).

---

## 11. Milestones

| #   | Milestone            | Done when                                                        | Status |
| --- | -------------------- | ---------------------------------------------------------------- | ------ |
| M0  | Scaffold             | compose up, Asterisk healthy, 5060 reachable                     | done   |
| M1  | Registration         | GSM2SIP registers as 1001, `pjsip show contacts` shows Reachable | done   |
| M2  | Inbound voice        | Call to number rings an application endpoint and gets audio      | done   |
| M3  | Outbound voice       | API originate dials a GSM number through a chosen number         | done   |
| M4  | SMS                  | Inbound MESSAGE reaches API; outbound MESSAGE is delivered       | done   |
| M5  | Dynamic gateways     | New gateway added by DB rows + reload, no conf edits             | done   |
| M6  | Number → app binding | Changing a number's application affects the next call, no reload | done   |
| M7  | Control API          | Full endpoint surface + call/message records                     | done   |
| M8  | Hardening            | Auth, rate limits, CDR retention, tests                          | done   |

### Verification

- `docker compose --profile test run --rm api-test` → 27 unit + 21 e2e.
  The e2e boots the full `AppModule` (real DI graph) against real Postgres and
  a fake ARI that mirrors the Asterisk ARI contract (Basic auth, status codes,
  channel/bridge state, response shapes).
- Live stack: `docker compose up -d --build` → `GET /health` returns
  `{"status":"ok","db":true,"ari":true,"ariEvents":true}`; PJSIP Realtime provisions endpoints;
  inbound and outbound calls carry media; SMS is sent/received with delivery reports.

---

## 12. Open questions

1. Asterisk image: no official Docker Hub image, so `andrius/asterisk:22.10.1_debian-trixie`
   is pinned (`ASTERISK_TAG`). The image ships `res_config_pgsql.so` and
   `chan_websocket.so`; Asterisk 22 reads realtime settings from `res_pgsql.conf`.
2. Packaging: Docker Desktop on Windows.

---

## 13. Constraints and environment

- Windows host; media/telephony runs in Linux Docker.
- `5060` and the RTP range are available.
- GSM2SIP registers outbound; Asterisk must be the registrar it points at.
- Gateway numbers are the phone numbers themselves — no DID purchase required.
- Asterisk 22.10.1 is pinned in `docker-compose.yml` / `.env` via `ASTERISK_TAG`;
  it provides `res_pjsip`, `chan_websocket` and SMS.
