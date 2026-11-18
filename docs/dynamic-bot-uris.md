# Dynamic bot URIs for WebSocket applications

Status: research / design note
Scope: GSM2SIPTelephony control plane, Asterisk `chan_websocket` application legs
Related: `PLAN.md` §6.5, `README.md`, `apps/api/src/modules/calls/dial-string.ts`

## 1. Question

Applications have a `targetUri`. Today a WebSocket application's `targetUri` is a
**section name** in `asterisk/conf/websocket_client.conf`, not a URL. Users want
to host their own Pipecat bot in the cloud, hand us its answer URI, and bind
different bots to different applications. That requires deciding how a dynamic,
per-application (possibly per-call) bot URL can work with Asterisk.

This note records the current behaviour, what Asterisk actually supports, three
implementation options, and which one is future-safe.

## 2. How it works today

```
API (control plane)                          Asterisk                        Bot (currently host:7860)
  originate app leg
  endpoint = WebSocket/pipecat/c(slin16)v(callId=…)
        │                                        │
        └────────── ARI POST /channels ─────────►│
                                                 │ [pipecat] uri = ${BOT_WS_URI}
                                                 ├────── WS handshake ───────►│ accept + subprotocol "media"
                                                 │◄───── media (slin16) ──────►│  <- application "answer"
                                                 │
                                                 │ StasisStart [app-leg,<uuid>]
                                                 │────────── ARI event ───────►│ API
                                                 │                             │ appLegAnswered()
                                                 │◄──── answer GSM + bridge ───│
```

Relevant code:

| Concern | Location |
|---|---|
| Application leg dial string | `apps/api/src/modules/calls/dial-string.ts:26-39` |
| Originate app leg | `apps/api/src/modules/calls/call-lifecycle.service.ts:65-86` |
| App leg answered / bridge | `apps/api/src/modules/calls/call-events.service.ts:224-239` |
| `targetUri` validation | `apps/api/src/modules/applications/target-uri.ts:3-6` |
| Section + static URI | `asterisk/conf/websocket_client.conf:3-13` |
| Env substitution allowlist | `asterisk/entrypoint.sh:5` |
| `host.docker.internal` mapping | `docker-compose.yml:47-48` |
| HTTP server (no TLS today) | `asterisk/conf/http.conf:1-5` |
| ARI user (read/write) | `asterisk/conf/ari.conf:6-10` |

Key properties:

- `BOT_WS_URI` is **not** an API answer endpoint. It is the address Asterisk dials
  for the application's media leg.
- `targetUri` for `targetType: "websocket"` must match `^[A-Za-z0-9_-]+$` and is
  resolved as a `websocket_client.conf` section. The actual URL lives in
  infrastructure config, not the DB (`target-uri.ts:3-6`). This was a deliberate
  SSRF guard.
- The application "answers" when its WebSocket accepts the connection. Asterisk
  then raises `StasisStart` with `app-leg,<uuid>`; only then does the API answer
  the GSM caller and bridge (`call-events.service.ts:231-238`).
- Media never traverses Node: Asterisk ↔ bot directly. That is why the URL must
  be resolvable by Asterisk, not by the API.
- `host.docker.internal` exists because the bot runs on the Windows host while
  Asterisk is containerized (`docker-compose.yml:47-48`). A containerized bot
  would use a compose service name instead.

Multiple applications today:

```
DB applications
  sales-bot    websocket  pipecat     ─┐
  support-bot  websocket  support     ─┤ resolved per call
  ivr          sip        PJSIP/2000  ─┘

websocket_client.conf (static)
  [pipecat]  uri = ${BOT_WS_URI}
  [support]  uri = ws://host.docker.internal:7861/api/calls/ws
```

N applications can share one section (distinguish with `extraHeaders`), or each
can reference its own section. Adding a section requires editing conf and
reloading Asterisk; the API needs no change.

## 3. The Vobiz / Plivo model

Both references implement "bring your own cloud bot" by being the media server:

```
Vobiz/Plivo ──POST answer_url──► your server ──200 XML──► <Stream>wss://…/ws</Stream>
Vobiz/Plivo ──WS upgrade──────► bot  (start → media* → stop)
```

- The bot URL is **data in an HTTP response**, so it can be arbitrary and
  per-call.
- Media protocol is JSON text frames + base64 μ-law/L16 (`start`, `media`,
  `stop`), not Asterisk's protocol.
- The provider opens the WebSocket; the bot is a server (FastAPI/Starlette in
  the Pipecat examples).

Asterisk is also a media server, but with the opposite contract: the destination
must already exist in `websocket_client.conf`.

## 4. What Asterisk 22.10.1 actually supports (verified)

Checked against the pinned image (`ASTERISK_TAG=22.10.1_debian-trixie`) by
reading the matching source tree.

| Capability | Result | Evidence |
|---|---|---|
| Inline URL in `Dial(WebSocket/<x>)` | **No.** `<x>` must be a section; `uri` is static per section. | `channels/chan_websocket.c` → `ast_websocket_client_retrieve_by_id()` |
| Upstream support for custom URI | Open improvement, not merged. | [asterisk#1352](https://github.com/asterisk/asterisk/issues/1352) |
| ARI `POST /channels/externalMedia?transport=websocket&encapsulation=none` | **No inline URL.** `external_host` must be an existing section id (client) or `INCOMING` (server). | `res/ari/resource_channels.c`: "external_host must be a valid websocket_client connection id" |
| Per-call data to the bot | **Yes.** `v(k=v,…)` is appended to the section URI as query parameters (`?` / `&`). | `res/res_websocket_client.c` → `ast_websocket_client_add_uri_params()` |
| Reload without restart | **Yes.** `reload_module()` → `ast_sorcery_reload()`; per-call configs are read per call and existing calls are unaffected. | `res/res_websocket_client.c`, ARI `PUT /asterisk/modules/{moduleName}` |
| Config includes | **Yes.** `#include`, `#tryinclude`, `#exec`. | `main/config.c` |
| Incoming mode (Asterisk listens) | **Yes.** `WebSocket/INCOMING`, `MEDIA_WEBSOCKET_CONNECTION_ID`, endpoint `/media/<uuid>`; the UUID is the only credential (no auth check). | `channels/chan_websocket.c` |
| Keepalive / proxy options | **Not in 22.10.1.** `enable_pingpongs`, `enable_tcp_keepalives`, `proxy_host`, `write_timeout` arrived in 22.11/22.12. | res_websocket_client option table |

Implications:

- Any outbound media WebSocket requires a `websocket_client` section.
- Dynamic endpoints therefore need either (a) config writes + reload, (b) a
  relay/proxy with one static section, or (c) inverting the connection.
- Per-call query parameters already work, so `callId`, `toNumber`,
  `fromNumber`, `gateway`, `extraHeaders` remain unchanged in every option.

## 5. Options

### Option A — generate a section per application (client mode)

Keep "we dial the user's cloud bot"; make the section dynamic.

```
DB applications: answerUrl (https), mediaUri (wss), wsUsername, wsPassword, wsTlsVerify, wsCaFile
        │  on create/update/startup, debounced
        ▼
renderer  →  /etc/asterisk/generated/websocket_client.dynamic.conf
             [app_<uuid>]
             type = websocket_client
             uri = wss://…
             protocols = media
             connection_type = per_call_config
             connection_timeout = 3000
             reconnect_interval = 500
             reconnect_attempts = 2
             tls_enabled = yes
             verify_server_cert = yes
             username = …
             password = …
        │  atomic write (temp + rename)
        ▼
ARI PUT /ari/asterisk/modules/res_websocket_client.so

dial: WebSocket/app_<uuid>/c(slin16)v(callId=…,toNumber=…,fromNumber=…,gateway=…,extraHeaders=…)
```

Implementation steps:

1. **Schema** — add `answerUrl`, `mediaUri`, `wsUsername`, `wsPassword`
   (encrypted at rest), `wsTlsVerify`, `wsCaFile`; migration + drizzle snapshot.
   Keep `targetUri` as the legacy section name. When `mediaUri`/`answerUrl` is
   set, the section id is derived (`app_<uuid>`), never user-supplied.
2. **Config include** — append `#tryinclude "/etc/asterisk/generated/websocket_client.dynamic.conf"`
   to `asterisk/conf/websocket_client.conf`.
3. **Shared volume** — mount a named volume at `/etc/asterisk/generated` in both
   `asterisk` (rw) and `api` (rw).
4. **Provisioner** — `apps/api/src/modules/applications/ws-client-provisioner.service.ts`:
   validate → render → atomic write → reload → reconcile on startup and every
   ~60 s. Serialize writes (single writer or DB advisory lock); debounce changes.
5. **ARI** — add `reloadModule(name)` to `apps/api/src/modules/ari/ari.client.ts`
   (generic `request()` already exists at `ari.client.ts:29`).
6. **Validation** — replace `target-uri.ts:3-6` rules for WebSocket apps:
   `wss://` only in production, optional `ws://` in dev; no userinfo; no
   newlines/control chars; host must resolve to a public IP (deny
   loopback/private/link-local) unless explicitly allowlisted; optional domain
   allowlist; credentials restricted to a safe charset (Asterisk treats `;` as a
   comment start).
7. **Health/observability** — expose rendered section count, last reload time,
   last render error; log reload failures.
8. **Tests** — unit tests for the renderer (including injection attempts); e2e
   with the fake ARI asserting the reload call and the `app_<uuid>` dial string;
   a live test pointing `mediaUri` at `simple_bot.py`.

Pros:

- Smallest diff; no new runtime service; media stays direct Asterisk ↔ bot.
- Works with the existing `pipecat-asterisk` server-style bot unchanged.
- Reload is safe for in-flight calls; URL changes take effect for new calls.

Cons / limits:

- One URL per application. Rotating/signed per-call URLs require a reload per
  call (races, writes) — not viable.
- Depends on Asterisk config file ownership, include semantics, sorcery reload,
  and a shared volume. Multiple Asterisk nodes need the same file/reloads.
- Asterisk becomes the SSRF boundary (it dials user-supplied hosts).
- Config injection surface must be handled carefully (newlines, `;`, section
  names, credentials).

### Option B — one static `[edge]` section plus your own WebSocket proxy (CPaaS parity)

Asterisk dials a fixed section; the proxy selects the real bot per call.

```
[edge]  uri = wss://edge.internal/media     (never changes)

dial: WebSocket/edge/c(slin16)v(appId=<uuid>,callId=…,toNumber=…,…)

Asterisk ──WS──► edge ──read appId──► resolve mediaUri
                             │        (or POST answerUrl, Vobiz-style)
                             └──WS──► bot (Sec-WebSocket-Protocol: media)
                        pipe text + binary frames both ways
```

Implementation steps:

1. **App model** — same `answerUrl` / `mediaUri` / per-app auth fields as A.
2. **Static section** — add `[edge]` to `websocket_client.conf`; keep the rest
   unchanged.
3. **Dial string** — add `appId=<uuid>` to `v()` in `dial-string.ts:31-37`.
4. **Edge service** — new stateless service (FastAPI/Node):
   - accept a WS with subprotocol `media`;
   - read and validate `appId`;
   - resolve the upstream (stored `mediaUri`, or POST `answerUrl` with
     `{applicationId, callId, toNumber, fromNumber}` and expect `{uri, username?, password?}`);
   - open the upstream WS with `Sec-WebSocket-Protocol: media`, forward the
     query (minus `appId`), then pipe text and binary frames opaquely;
   - close both sides on either close, enforce idle/connect timeouts, cap
     message sizes, emit metrics.
5. **Security** — SSRF checks live at the edge: `wss://` only, resolve DNS and
   reject private/loopback/link-local ranges, optional domain allowlist, TLS
   verification, per-app credentials, no redirects.
6. **Compose/HA** — add the edge behind a TCP load balancer; run at least two
   replicas; keep the edge close to Asterisk (same region/host) to minimize the
   extra hop.
7. **Tests** — a fake bot WS server for e2e; latency/backpressure tests; SSRF
   unit tests; ensure the edge forwards the `media` subprotocol and does not
   buffer unboundedly.

Pros:

- Fully dynamic: arbitrary URLs, per-call `answerUrl`, per-tenant credentials.
- No Asterisk config writes or reloads; no SSRF from Asterisk.
- Protocol-agnostic forwarding: it does not need to understand chan_websocket
  `slin16` framing, only pass binary/text frames.
- Central place for auth, rate limits, recording/tapping, metrics, and later
  Plivo/Vobiz protocol translation.
- Survives Asterisk upgrades, multiple Asterisk nodes, or a future media-server
  swap. If [#1352](https://github.com/asterisk/asterisk/issues/1352) lands, the
  edge can be bypassed or retained for policy.

Cons:

- One extra media hop (~a few ms in-region) and doubled bandwidth.
- A new HA-critical service to run, scale, and monitor.
- Slightly more moving parts (edge + existing stack).

### Option C — invert the connection (`WebSocket/INCOMING`)

Create the channel with `WebSocket/INCOMING/c(slin16)`, read
`MEDIA_WEBSOCKET_CONNECTION_ID` over ARI, POST it to the app's `answerUrl`, and
let the bot connect to `wss://<asterisk>/media/<uuid>`.

Pros:

- Zero config writes; per-call URLs; no outbound SSRF.
- Matches the "answer callback" shape of Vobiz/Plivo.

Cons:

- The bot must be a **WebSocket client**. `pipecat_asterisk.AsteriskWebsocketTransport`
  currently takes a FastAPI server-side `WebSocket`, so existing cloud bots
  need an adapter.
- Requires exposing Asterisk HTTP over TLS (`http.conf` is `tlsenable=no` today,
  port 8088). The UUID in the URL is a bearer token and must not leak in logs.
- No authentication on the media endpoint beyond the unguessable UUID; add a TLS
  reverse proxy and/or IP allowlist.

## 6. Comparison

| | A: generated sections | B: edge proxy | C: INCOMING |
|---|---|---|---|
| Per-call URI | No (per app) | Yes | Yes |
| Extra media hop | No | Yes (~ms) | No |
| New service | small provisioner | edge proxy | public TLS endpoint |
| Bot must be a WS client | No | No | Yes |
| Asterisk config writes | Yes | No | No |
| Reload required | Yes, per change | No | No |
| SSRF boundary | Asterisk | Edge (controllable) | None (inbound only) |
| Works with `pipecat-asterisk` today | Yes | Yes | No (adapter needed) |
| Multi-Asterisk friendly | Weak (file sync) | Yes | Yes |
| Future headroom | Low | High | Medium |

## 7. Which is future-safe?

**B is future-safe; A is a tactical shortcut.**

- **A depends on Asterisk internals**: config file writes, `#tryinclude`,
  sorcery reload semantics, a shared volume, and one Asterisk instance staying
  in sync. Some of that can change upstream, and it does not extend to per-call
  URLs, multiple Asterisk nodes, or a future media-server swap.
- **Per-call routing is already solved in B.** Signed/rotating bot URLs,
  per-tenant auth, and failover between bot URLs are just edge logic in B; A
  plateaus at "one URL per application" and needs a reload per call to go
  further.
- **Product features land on the edge.** Auth, rate limits, SSRF allowlists,
  recording/tapping, per-bot metrics, and eventually Plivo/Vobiz JSON ↔
  chan_websocket translation all belong to B. A cannot host them.
- **B survives protocol/version churn.** It forwards binary/text frames
  opaquely, so Asterisk upgrades and chan_websocket protocol tweaks do not
  ripple. If inline URIs become possible upstream, B remains useful for policy
  or can be bypassed.
- **B converges on the CPaaS architecture.** Vobiz/Plivo are media server +
  edge; B puts the platform on the same shape instead of diverging.

Accepted costs for B: one extra media hop, doubled media bandwidth, and an
HA-critical service to operate.

Pragmatic path: model the data the same way for both (`answerUrl`, `mediaUri`,
per-app transport credentials), ship **A only if you need it immediately** for
stable URLs, but treat **B as the target**. Otherwise the dial path is rewritten
when per-call URLs or multi-node Asterisk arrive.

## 8. Cross-cutting risks and notes

- **Protocol mismatch.** Cloud bots built from the Vobiz/Plivo guides speak
  JSON/base64 (`VobizFrameSerializer`), not chan_websocket binary `slin16`.
  Our `simple_bot.py` uses `pipecat-asterisk` for that reason. Document the bot
  contract, or add translation at the edge later.
- **Asterisk pin.** 22.10.1 predates `enable_pingpongs`,
  `enable_tcp_keepalives`, `proxy_host`, and `write_timeout`. For long cloud
  calls behind NAT, bump `ASTERISK_TAG` to 22.12+/23.x and re-verify
  `chan_websocket.so`, `res_config_pgsql.so`, and PJSIP Realtime.
- **Connection timeout.** The current `connection_timeout = 500` ms is fine for
  a local bot and too short for the public internet; use ~3000 ms per section
  and tune `reconnect_attempts`.
- **Secrets.** `wsPassword` must be encrypted at rest and never echoed by the
  API. Current DB posture is plaintext for `sipPassword`; do not repeat that for
  user-supplied bot credentials.
- **SSRF / DNS rebinding.** Validate scheme and host, resolve DNS, and deny
  private ranges. DNS can change between render and connect; pin or allowlist
  domains where the threat model requires it.
- **Config injection (A).** Derive section names from UUIDs, reject newlines,
  and restrict credential characters. Asterisk treats `;` as a comment.
- **Multi-replica API (A).** Serialize render + reload; use probe/lock or a single
  writer. Atomic rename prevents a reload from reading a half-written file.
- **Failure handling.** Validate before rendering so a bad app cannot break the
  whole config; keep the last good file; alert on reload errors. Health should
  report the rendered section count and last reload status.

## 9. Decision checklist

1. Are bot URLs stable per application, or can they rotate per call?
   - Stable → A is acceptable.
   - Rotating / answer-URL driven → B (or C).
2. Will there be more than one Asterisk node or a future media-server change?
   - Yes → B.
3. Must users authenticate their bot (Basic auth / mTLS / headers)?
   - Yes → per-app credentials; B also supports header injection.
4. Is an extra media hop acceptable for lower ops complexity later?
   - Yes → B.
5. Do you want to support Plivo/Vobiz-style bots without asking users to switch
   serializers?
   - Yes → B with protocol translation (future phase).

## 10. References

- Asterisk WebSocket channel driver:
  https://docs.asterisk.org/Configuration/Channel-Drivers/WebSocket/
- `res_websocket_client` options:
  https://docs.asterisk.org/Latest_API/API_Documentation/Module_Configuration/res_websocket_client/
- ARI Channels (`/channels/externalMedia`):
  https://docs.asterisk.org/Latest_API/API_Documentation/Asterisk_REST_Interface/Channels_REST_API/
- ARI outbound WebSockets (reload behaviour):
  https://docs.asterisk.org/Configuration/Interfaces/Asterisk-REST-Interface-ARI/ARI-Outbound-Websockets/
- Upstream custom-URI request:
  https://github.com/asterisk/asterisk/issues/1352
- Vobiz × Pipecat:
  https://www.vobiz.ai/docs/integrations/pipecat
- Plivo × Pipecat:
  https://www.plivo.com/docs/voice-agents/audio-streaming/integration-guides/pipecat/overview
- `pipecat-asterisk` (Asterisk serializer/transport):
  https://github.com/NikolayShakin/pipecat-asterisk
