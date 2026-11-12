# GSM2SIP Telephony Layer — Plan

Self-hosted telephony layer that turns a **GSM2SIP** gateway and its SIMs into
programmable **inbound / outbound voice and SMS** endpoints, built on
**Asterisk 24** and **GSM2SIP** only.

No AI, no Pipecat, no bot code in this repository. The telephony layer terminates
SIP/RTP, routes calls, originates calls, and hands media to a pluggable
application endpoint (WebSocket or SIP).

---

## 1. Goal

Reproduce the useful part of a Plivo/Twilio-style platform locally:

- One or more GSM2SIP devices register to Asterisk.
- Each SIM is a "number" that can be bound to an "application".
- Inbound calls to a SIM are routed to that SIM's application.
- Outbound calls are placed through a chosen SIM.
- SMS is sent and received over SIP `MESSAGE`.
- Gateways, SIMs, applications and bindings are managed at runtime — no
  copy-paste of `.conf` blocks per device, no service restart.

---

## 2. Scope

### In scope

| Area | Deliverable |
| --- | --- |
| SIP registrar | Asterisk 24 `res_pjsip` accepts GSM2SIP REGISTER |
| Gateway provisioning | Dynamic endpoints via PJSIP Realtime (DB), not conf blocks |
| Inbound voice | SIM → application routing, per-SIM context |
| Outbound voice | Application → SIM originate with SIM selection |
| SMS | Inbound/outbound SIP `MESSAGE` |
| Control plane | Thin HTTP API for numbers, applications, calls, messages |
| Persistence | DB for config, bindings, call/message records |
| Records | CDR/call metadata and delivery status |

### Out of scope (separate systems)

- Pipecat pipelines, LLM/STT/TTS, Pipecat Cloud.
- The Android app itself (this layer only relies on its SIP contract).
- Real Plivo/Twilio migration.
- Billing, multi-tenant accounts, number purchase.
- Media/AI processing beyond bridging to an application endpoint.

---

## 3. Topology

```
              SIM 0                    SIM 1
                |                        |
                +------ GSM2SIP ---------+
                           |
                    PJSIP REGISTER / INVITE
                           |
                    +------v--------------------------+
                    |         Asterisk 24             |
                    |  registrar | routing | media    |
                    |                                 |
                    |  inbound : SIM -> application   |
                    |  outbound: application -> SIM   |
                    |  SMS     : MESSAGE <-> app      |
                    +------+--------------------------+
                           |
                application endpoint (pluggable)
                  - WebSocket (chan_websocket)
                  - SIP URI (softphone / trunk)
                  - ARI/Stasis app
```

A GSM2SIP device is **one SIP UA** (one `server`/`user`/`pass`) regardless of how
many SIMs it holds. The SIM is selected per call by the gateway headers, not by a
separate registration.

---

## 4. Core decisions

| Decision | Choice | Reason |
| --- | --- | --- |
| SIP/media engine | Asterisk 24 LTS | `chan_websocket` built in (free), PJSIP registrar, SMS |
| Transport to gateway | PJSIP `transport-udp:5060` | Matches GSM2SIP defaults |
| Codecs | `g722` (16 kHz) + `alaw` | Gateway offers G.722; wideband preserved |
| Gateway model | One endpoint per **device** | App registers once; SIMs are headers |
| SIM selection (out) | `X-GSM-From` | App requirement |
| SIM identification (in) | `X-GSM-To` | `X-GSM-From` is the human caller |
| Dynamic provisioning | PJSIP Realtime + `pjsip reload` | No conf editing per device |
| SIM → application | DB/AstDB lookup at call time | No reload, Plivo "number→app" model |
| Application target | Pluggable (WS or SIP) | Keep bot out of this repo |
| Config storage | Postgres | Already used by the wider project |
| Control API | Python + FastAPI | Small, async, easy AMI/ARI integration |

### Gateway SIP contract (from the app)

- REGISTER: digest auth, `user`/`pass`, re-register before expiry.
- Server → gateway INVITE **must** carry both `X-GSM-From` and `X-GSM-To`,
  otherwise the app replies `488` (`CallOrchestrator.kt`).
- Numbers must be strict `+E.164`.
- Outbound: `X-GSM-From` selects the SIM; `X-GSM-To` is the destination.
- Inbound: `X-GSM-To` is the SIM that was dialled; `X-GSM-From` is the caller.

---

## 5. Object model

| Object | Meaning | Example |
| --- | --- | --- |
| **Gateway** | A GSM2SIP device | `gsm-1`, SIP user `1001` |
| **Number** | A SIM/MSISDN on a gateway | `+919876543210` |
| **Application** | A routing target | `apps/ivr`, `apps/support` |
| **Route** | Number → application binding | `+91…210 → apps/support` |
| **Call** | One call record | uuid, direction, numbers, SIM, status |
| **Message** | One SMS record | uuid, src, dst, body, status |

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
caller -> SIM -> GSM2SIP --INVITE (X-GSM-To=SIM, X-GSM-From=caller)--> Asterisk
Asterisk [from-gsm]:
  sim = PJSIP_HEADER(read,X-GSM-To)
  app = DB(gsm/number/<sim>/application)      ; no reload
  Goto(app context)
  -> bridge to application endpoint
```

Draft:

```
[from-gsm]
exten = _+X.,1,Set(SIM=${PJSIP_HEADER(read,X-GSM-To)})
 same = n,Set(APP=${DB(gsm/number/${SIM}/application)})
 same = n,GotoIf($["${APP}" = ""]?unrouted)
 same = n,Goto(${DB(gsm/number/${SIM}/context)},${EXTEN},1)

[unrouted]
exten = _+X.,1,Hangup(21)
```

### 6.3 Outbound call

```
API -> AMI Originate / ARI POST /channels
     Channel = PJSIP/<gateway>/sip:+E164@<host>
     Variables: X-GSM-From=<SIM>, X-GSM-To=<E164>, X_APP=<application>
GSM2SIP dials the GSM number
```

The API enforces which application may use which SIM (route table) before
originating.

### 6.4 SMS

```
inbound : GSM2SIP --MESSAGE--> Asterisk message_context -> ARI event -> API
outbound: API -> AMI MessageSend / ARI -> MESSAGE with X-SMS-From, X-SMS-To
```

`message_context` is a single literal per endpoint, so per-device SMS contexts
must come from generated config or Realtime.

---

## 7. Dynamic provisioning

### Realtime tables

- `ps_aors`
- `ps_auths`
- `ps_endpoints`
- `ps_endpoint_id_ips` (optional, IP trust)
- `ps_contacts` (managed by Asterisk)

Adding a gateway = insert rows + `pjsip reload`. No daemon restart.

### Runtime routing keys (AstDB or DB)

```
gsm/number/<msisdn>/application   -> application id
gsm/number/<msisdn>/context       -> dialplan context
gsm/application/<id>/endpoint     -> ws client or SIP URI
```

These are read per call; changing them needs **no reload**.

### Context per SIM

A PJSIP endpoint has one fixed `context`. Per-SIM behaviour is done with a
`Goto` to the context stored for that MSISDN, so each SIM can have a different
inbound flow without a new endpoint.

---

## 8. Control API (target surface)

Plivo-shaped, minimal:

```
POST   /v1/gateways                 {name, sip_user, sip_password, host}
GET    /v1/gateways
POST   /v1/numbers                  {msisdn, gateway_id}
PATCH  /v1/numbers/{msisdn}          {application_id}
POST   /v1/applications             {name, target, context}
GET    /v1/applications
POST   /v1/calls                    {from, to, application_id}
GET    /v1/calls/{uuid}
POST   /v1/calls/{uuid}             {action: "hangup" | "transfer"}
POST   /v1/messages                 {src, dst, text}
GET    /v1/messages/{uuid}
```

Webhooks (later): `call.answered`, `call.completed`, `message.status`.

---

## 9. Data model

```
gateways(id, name, sip_user, sip_password, host, enabled)
numbers(msisdn, gateway_id, application_id, context, enabled)
applications(id, name, target_type, target_uri, context, enabled)
routes(application_id, msisdn, direction)        -- authorization
calls(uuid, direction, from_number, to_number, sim, application_id, status, started_at, answered_at, ended_at)
messages(uuid, direction, src, dst, body, status, created_at)
```

`gateways` maps to the `ps_*` rows; the rest are application data.

---

## 10. Repository layout

```
GSM2SIPTelephony/
  PLAN.md
  .env.example
  docker-compose.yml
  asterisk/
    Dockerfile
    conf/
      pjsip.conf              # transport + realtime wiring
      extensions.conf         # from-gsm / from-app / from-sms
      ari.conf
      http.conf
      modules.conf
      manager.conf
  control/
    pyproject.toml
    app/
      main.py
      db.py
      models.py
      ami.py
      routers/
        gateways.py
        numbers.py
        applications.py
        calls.py
        messages.py
  sql/
    schema.sql
    seed.sql
```

---

## 11. Milestones

| # | Milestone | Done when |
| --- | --- | --- |
| M0 | Scaffold | compose up, Asterisk healthy, 5060 reachable |
| M1 | Registration | GSM2SIP registers as 1001, `pjsip show contacts` shows Reachable |
| M2 | Inbound voice | Call to SIM rings an application endpoint and gets audio |
| M3 | Outbound voice | API originate dials a GSM number through a chosen SIM |
| M4 | SMS | Inbound MESSAGE reaches API; outbound MESSAGE is delivered |
| M5 | Dynamic gateways | New gateway added by DB rows + reload, no conf edits |
| M6 | SIM → app binding | Changing a number's application affects the next call, no reload |
| M7 | Control API | Full endpoint surface + call/message records |
| M8 | Hardening | Auth, rate limits, CDR retention, tests |

---

## 12. Open questions

1. Asterisk 24 image: no official Docker Hub image; use `andrius/asterisk`
   (verify a `24` tag) or a small source-built image.
2. Control API language: FastAPI (proposed) vs. Go/Node.
3. Application target for M2: WebSocket (bot later) vs. SIP softphone.
4. SMS inbound consumer: ARI event vs. dialplan `MessageSend`/AGI.
5. Storage of dynamic routing keys: AstDB vs. Postgres + cache.
6. Packaging: Docker Desktop on this Windows host for now.

---

## 13. Constraints and environment

- Windows host; media/telephony runs in Linux Docker.
- FreeSWITCH Windows install has been removed; `5060` and the RTP range are free.
- GSM2SIP registers outbound; Asterisk must be the registrar it points at.
- Gateway numbers are the SIMs themselves — no DID purchase required.
- Asterisk 24 is an LTS (released 2026-11-05) and includes `chan_websocket`.
- Do not modify the `Projects\Multi-Agent` and `Projects\GSM2SIP` repositories; it is reference only.
