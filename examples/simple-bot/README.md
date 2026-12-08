# simple-bot

Minimal voice bot for the GSM2SIPTelephony stack. It serves an
**Answer URL** (`POST /answer` → `<Response><Record><Stream>`) and a **μ-law
8 kHz media WebSocket** (`/ws`) handled by Pipecat's `PlivoFrameSerializer`, and
can place **outbound calls** through the control plane's REST API.

The account's `authId`/`authToken` from `POST /v1/accounts` are read as
`AUTH_ID`/`AUTH_TOKEN` and sent as HTTP Basic auth.

Speech is Deepgram Flux for both STT (`DeepgramFluxSTTService`) and TTS
(`DeepgramFluxTTSService`); the LLM is OpenAI-compatible.

## Setup

Requires [uv](https://docs.astral.sh/uv/getting-started/installation/).

```powershell
cd examples/simple-bot
uv sync
Copy-Item .env.example .env   # then fill in the keys
```

`.env`:

| Variable             | Purpose                                                |
| -------------------- | ------------------------------------------------------ |
| `OPENAI_API_KEY`     | LLM key                                                |
| `OPENAI_BASE_URL`    | Optional OpenAI-compatible base URL                    |
| `OPENAI_MODEL`       | LLM model (default `gpt-4o-mini`)                      |
| `DEEPGRAM_API_KEY`   | Deepgram key for Flux STT **and** TTS                  |
| `DEEPGRAM_TTS_VOICE` | Flux voice (default `flux-cole-en`)                    |
| `AUTH_ID`            | Account `authId` (HTTP Basic username)                 |
| `AUTH_TOKEN`         | Account `authToken` (HTTP Basic password)              |
| `PHONE_NUMBER`       | Account number to dial outbound from                   |
| `API_URL`            | Control API base URL (default `http://127.0.0.1:3080`) |
| `ANSWER_URL`         | Answer URL the stack dials for outbound                |

## Run

```powershell
uv run simple_bot.py --port 7860
```

Endpoints:

- `GET|POST /answer` — Answer URL; returns the `<Stream>` XML with a session
  `<Record>`. It embeds the caller's `CallUUID`/`From`/`To`/`Direction`, and adds
  every extra Answer URL param (Plivo's `extraHeaders` pairs) as an individual
  query param on the WebSocket URL. The `answer_url` query wins over the form
  body.
- `GET|POST /hangup` — Hangup URL; acknowledges the end-of-call callback.
- `GET|POST /recording` — Recording callback; logs the finished recording.
- `WS /ws` — Plivo media stream (the stack's `ws-edge` relays Asterisk audio here).
- `POST /start` — Outbound call; `POST /v1/calls` with Basic auth (below).
- `GET /health` — liveness probe.

The bot registers an `end_conversation` tool. When the caller says goodbye, the
LLM calls it: the bot says a short goodbye, pushes `EndWorkerFrame`, and closes
the WebSocket. The relay closes the call leg on a normal close (`1000`).

Every call is recorded: `/answer` returns `<Record recordSession="true">` next to
`<Stream>`, so the stack records both parties for the whole session and posts the
finished WAV back to `/recording` (`RecordUrl`, `RecordingDurationMs`). This
needs the stack's S3 and shared recording volume, which it requires anyway.

The bot must listen on `0.0.0.0` so the `ws-edge` container can reach it via
`host.docker.internal`.

## Register in the stack

Sign up once and copy `authId`/`authToken` into `.env`, then create the
application with the same HTTP Basic credentials every `/v1/*` call uses. The
bot reads `.env` itself, but your shell does not, so set the values there too:

```powershell
$env:AUTH_ID = "AC..."       # from POST /v1/accounts
$env:AUTH_TOKEN = "..."      # from POST /v1/accounts
$env:API_URL = "http://127.0.0.1:3080"
```

```powershell
curl -u "$env:AUTH_ID:$env:AUTH_TOKEN" `
  -X POST "$env:API_URL/v1/applications" `
  -H "Content-Type: application/json" `
  -d '{
    "name": "simple-bot",
    "answerUrl": "http://host.docker.internal:7860/answer",
    "answerMethod": "POST",
    "hangupUrl": "http://host.docker.internal:7860/hangup",
    "hangupMethod": "POST"
  }'
```

The stack dials the Answer URL from inside Docker, so use
`http://host.docker.internal:7860/answer` (with `ALLOW_INSECURE_WS=true`).

The application is Plivo/Vobiz-shaped: the Answer URL response decides the
media, so there is no `targetType`, `contentType`, `bidirectional`,
`keepCallAlive`, or `statusCallbackUrl` on the application. `hangupUrl` is
optional and defaults to `answerUrl`.

Every callback is signed with the owning account's callback secret
(`X-GSM2SIP-Signature-V3`); this bot ignores the signature.

## Outbound calls

`POST /start` places an outbound call: it calls `POST /v1/calls` on
`API_URL` with `AUTH_ID`/`AUTH_TOKEN` as HTTP Basic auth.

```powershell
curl -X POST http://127.0.0.1:7860/start `
  -H "Content-Type: application/json" `
  -d '{"toNumber": "+14155550100"}'
```

`fromNumber` defaults to `PHONE_NUMBER`, and `answerUrl` defaults to
`ANSWER_URL`. The number must belong to the account and be bound to an
enabled gateway.
