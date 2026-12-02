# simple-bot

Minimal Plivo-style voice bot for the GSM2SIPTelephony stack. It serves an
**Answer URL** (`POST /answer` → `<Response><Stream>`) and a **μ-law 8 kHz media
WebSocket** (`/ws`) handled by Pipecat's `PlivoFrameSerializer`.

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

| Variable             | Purpose                               |
| -------------------- | ------------------------------------- |
| `OPENAI_API_KEY`     | LLM key                               |
| `OPENAI_BASE_URL`    | Optional OpenAI-compatible base URL   |
| `OPENAI_MODEL`       | LLM model (default `gpt-4o-mini`)     |
| `DEEPGRAM_API_KEY`   | Deepgram key for Flux STT **and** TTS |
| `DEEPGRAM_TTS_VOICE` | Flux voice (default `flux-cole-en`)   |

## Run

```powershell
uv run simple_bot.py --port 7860
```

Endpoints:

- `GET|POST /answer` — Answer URL; returns the `<Stream>` XML. It embeds the
  caller's `CallUUID`/`From`/`To`/`Direction`, and adds every extra
  Answer URL param (Plivo's `extraHeaders` pairs) as an individual query param
  on the WebSocket URL. The `answer_url` query wins over the form body.
- `GET|POST /hangup` — Hangup URL; acknowledges the end-of-call callback.
- `WS /ws` — Plivo media stream (the stack's `ws-edge` relays Asterisk audio here).
- `GET /health` — liveness probe.

The bot registers an `end_conversation` tool. When the caller says goodbye, the
LLM calls it: the bot says a short goodbye, pushes `EndWorkerFrame`, and closes
the WebSocket. The relay closes the call leg on a normal close (`1000`).

The bot must listen on `0.0.0.0` so the `ws-edge` container can reach it via
`host.docker.internal`.

## Register in the stack

The stack dials the Answer URL from inside Docker, so use
`http://host.docker.internal:7860/answer` (with `ALLOW_INSECURE_WS=true`).

```http
POST /v1/applications
{
  "name": "simple-bot",
  "answerUrl": "http://host.docker.internal:7860/answer",
  "answerMethod": "POST",
  "hangupUrl": "http://host.docker.internal:7860/hangup",
  "hangupMethod": "POST"
}
```

The application is Plivo/Vobiz-shaped: the Answer URL response decides the
media, so there is no `targetType`, `contentType`, `bidirectional`,
`keepCallAlive`, or `statusCallbackUrl` on the application. `hangupUrl` is
optional and defaults to `answerUrl`.

Every callback is signed with the platform `CALLBACK_SECRET`
(`X-GSM2SIP-Signature-V3`); this bot ignores the signature.
