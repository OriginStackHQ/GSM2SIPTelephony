"""Inbound media bot for the GSM2SIPTelephony stack.

Speaks the audio streaming contract the stack uses: an Answer URL that
returns ``<Response>`` with a ``<Record>`` session recording and a
``<Stream>``, plus a μ-law 8 kHz media WebSocket handled by
``PlivoFrameSerializer``. Point the application's Answer URL at
``http://host.docker.internal:7860/answer``.

Extra Answer URL query params are added to the media WebSocket URL as individual
query params.

    uv run simple_bot.py            # or: uv run python simple_bot.py --port 7860
"""

import argparse
import json
import os
import uuid
from urllib.parse import parse_qsl, urlencode
from xml.sax.saxutils import escape

import aiohttp
import uvicorn
from dotenv import load_dotenv
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response
from loguru import logger
from pipecat.frames.frames import EndWorkerFrame, TTSSpeakFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContext,
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection
from pipecat.serializers.plivo import PlivoFrameSerializer
from pipecat.services.deepgram.flux.stt import DeepgramFluxSTTService
from pipecat.services.deepgram.flux.tts import DeepgramFluxTTSService
from pipecat.services.llm_service import FunctionCallParams
from pipecat.services.openai.llm import OpenAILLMService
from pipecat.transports.websocket.fastapi import (
    FastAPIWebsocketParams,
    FastAPIWebsocketTransport,
)
from pipecat.workers.runner import WorkerRunner

load_dotenv()

# Audio streaming is μ-law at 8 kHz; the pipeline runs at 16 kHz so the
# serializer resamples once on each side.
STREAM_SAMPLE_RATE = 8000
PIPELINE_SAMPLE_RATE = 16000

# Account credentials from POST /v1/accounts: `AUTH_ID` / `AUTH_TOKEN` are the
# `authId` / `authToken`, sent as HTTP Basic on every control-plane request.
API_URL = os.getenv("API_URL", "http://127.0.0.1:3080").rstrip("/")
# The control plane dials this from inside Docker, so it must not be 127.0.0.1.
ANSWER_URL = os.getenv(
    "ANSWER_URL", "http://host.docker.internal:7860/answer"
)

CALLBACK_PARAMS = {
    "From",
    "To",
    "RequestUUID",
    "CallUUID",
    "Direction",
    "Event",
    "CallStatus",
    "ALegUUID",
    "ALegRequestUUID",
}

SYSTEM_PROMPT = (
    "You are a friendly phone assistant. Your replies are converted to speech, "
    "so answer in one short sentence and never use emojis, markdown or special "
    "characters. If the caller is silent, ask if they are still there. "
    "When the caller says goodbye, asks to end the call, or the conversation is "
    "finished, call the end_conversation tool."
)


def build_end_conversation():
    ended = False

    async def end_conversation(params: FunctionCallParams):
        """End the conversation and shut down the bot.

        Call this when the caller says goodbye, asks to end the call, or the task
        is complete. Say a short goodbye first.
        """
        nonlocal ended
        if ended:
            # The LLM can re-call the tool after the first result; do not play
            # the goodbye twice or push a second end frame.
            await params.result_callback(None)
            return
        ended = True

        await params.llm.push_frame(
            TTSSpeakFrame("Thank you for calling. Goodbye!")
        )

        # `None` tells the LLM not to generate a follow-up response, so the
        # goodbye is spoken once (by the TTSSpeakFrame above).
        await params.result_callback(None)

        # Graceful shutdown: the worker converts this to an EndFrame, the
        # pipeline drains, and the transport closes the media WebSocket.
        await params.llm.push_frame(EndWorkerFrame(), FrameDirection.DOWNSTREAM)

    return end_conversation


app = FastAPI(title="GSM2SIP temporary inbound bot")


def create_llm() -> OpenAILLMService:
    return OpenAILLMService(
        api_key=os.getenv("OPENAI_API_KEY"),
        base_url=os.getenv("OPENAI_BASE_URL"),
        settings=OpenAILLMService.Settings(
            model=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
            system_instruction=SYSTEM_PROMPT,
        ),
    )


def create_stt() -> DeepgramFluxSTTService:
    return DeepgramFluxSTTService(
        api_key=os.environ["DEEPGRAM_API_KEY"],
        settings=DeepgramFluxSTTService.Settings(min_confidence=0.3),
    )


def create_tts() -> DeepgramFluxTTSService:
    return DeepgramFluxTTSService(
        api_key=os.environ["DEEPGRAM_API_KEY"],
        settings=DeepgramFluxTTSService.Settings(
            voice=os.getenv("DEEPGRAM_TTS_VOICE", "flux-cole-en"),
        ),
    )


def basic_auth() -> aiohttp.BasicAuth:
    """HTTP Basic credentials from the account's `authId` / `authToken`."""
    auth_id = os.getenv("AUTH_ID")
    auth_token = os.getenv("AUTH_TOKEN")
    if not auth_id or not auth_token:
        raise RuntimeError("AUTH_ID and AUTH_TOKEN must be set")
    return aiohttp.BasicAuth(auth_id, auth_token)


async def create_outbound_call(
    from_number: str, to_number: str, answer_url: str
) -> dict:
    """POST /v1/calls on the control plane with Basic auth."""
    async with aiohttp.ClientSession() as session:
        async with session.post(
            f"{API_URL}/v1/calls",
            auth=basic_auth(),
            json={
                "fromNumber": from_number,
                "toNumber": to_number,
                "answerUrl": answer_url,
            },
        ) as response:
            body = await response.text()
            if response.status != 201:
                raise RuntimeError(
                    f"control API error ({response.status}): {body}"
                )
            return json.loads(body)


@app.post("/start")
async def start_call(request: Request) -> Response:
    """Place an outbound call through the control plane using the account."""
    try:
        data = await request.json()
    except (TypeError, ValueError):
        return Response("invalid JSON", status_code=400, media_type="text/plain")
    if not isinstance(data, dict):
        return Response(
            "JSON object required", status_code=400, media_type="text/plain"
        )

    to_number = data.get("toNumber") or data.get("phone_number")
    from_number = data.get("fromNumber") or os.getenv("PHONE_NUMBER")
    if not to_number or not from_number:
        return Response(
            "fromNumber (or PHONE_NUMBER) and toNumber are required",
            status_code=400,
            media_type="text/plain",
        )
    answer_url = data.get("answerUrl") or ANSWER_URL

    try:
        call = await create_outbound_call(from_number, to_number, answer_url)
    except Exception as exc:
        logger.error("Outbound call failed: {}", exc)
        return Response(str(exc), status_code=502, media_type="text/plain")
    return JSONResponse(call, status_code=201)


@app.api_route("/answer", methods=["GET", "POST"])
async def answer(request: Request) -> Response:
    """Answer URL: point the media stream back at this server."""
    # Precedence: the answer_url query (caller context) wins over
    # the form body (provider params).
    form: dict[str, str] = {}
    if request.method == "POST":
        form.update(
            dict(
                parse_qsl(
                    (await request.body()).decode("utf-8"),
                    keep_blank_values=True,
                )
            )
        )
    form.update(dict(request.query_params))

    host = request.headers.get("host")
    if not host:
        return Response("missing Host header", status_code=400, media_type="text/plain")

    call_id = form.get("CallUUID") or ""
    extra_params = {
        key: value for key, value in form.items() if key not in CALLBACK_PARAMS
    }
    query = urlencode(
        {
            **extra_params,
            "callId": call_id,
            "from": form.get("From") or "",
            "to": form.get("To") or "",
            "direction": form.get("Direction") or "",
        }
    )
    ws_url = f"ws://{host}/ws?{query}"
    recording_callback_url = f"http://{host}/recording"
    logger.info("Answer for call {}: {}", call_id, ws_url)

    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Record recordSession="true" callbackUrl="{escape(recording_callback_url)}"/>
  <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">
    {escape(ws_url)}
  </Stream>
</Response>"""
    return Response(content=xml, media_type="application/xml")


@app.api_route("/hangup", methods=["GET", "POST"])
async def hangup(request: Request) -> Response:
    """Hangup URL: acknowledge the end-of-call callback."""
    return Response("ok", media_type="text/plain")


@app.api_route("/recording", methods=["GET", "POST"])
async def recording(request: Request) -> Response:
    """Recording callback: log the finished recording."""
    form: dict[str, str] = {}
    if request.method == "POST":
        form.update(
            dict(
                parse_qsl(
                    (await request.body()).decode("utf-8"),
                    keep_blank_values=True,
                )
            )
        )
    form.update(dict(request.query_params))

    logger.info(
        "Recording callback: callId={} recordingId={} url={} duration={}ms failed={} reason={}",
        form.get("CallUUID"),
        form.get("RecordingID"),
        form.get("RecordUrl"),
        form.get("RecordingDurationMs"),
        form.get("RecordingFailed"),
        form.get("ErrorReason"),
    )
    return Response("ok", media_type="text/plain")


async def run_bot(websocket: WebSocket, call_id: str) -> None:
    serializer = PlivoFrameSerializer(
        stream_id=uuid.uuid4().hex,
        call_id=call_id,
        params=PlivoFrameSerializer.InputParams(
            audio_in_sample_rate=STREAM_SAMPLE_RATE,
            audio_out_sample_rate=STREAM_SAMPLE_RATE,
            auto_hang_up=False,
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

    context = LLMContext(tools=[build_end_conversation()])
    user_aggregator, assistant_aggregator = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(),
    )

    pipeline = Pipeline(
        [
            transport.input(),
            create_stt(),
            user_aggregator,
            create_llm(),
            create_tts(),
            transport.output(),
            assistant_aggregator,
        ]
    )

    worker = PipelineWorker(
        pipeline,
        params=PipelineParams(
            audio_in_sample_rate=PIPELINE_SAMPLE_RATE,
            audio_out_sample_rate=PIPELINE_SAMPLE_RATE,
        ),
    )
    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        logger.info("Caller connected")
        # Canned greeting: no LLM round trip, so the caller hears audio at once.
        await worker.queue_frames(
            [TTSSpeakFrame("Hello, you are connected to the test bot. How can I help you?")]
        )

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        logger.info("Caller disconnected")
        await runner.cancel()

    await runner.run()


@app.websocket("/ws")
async def call_media_websocket(websocket: WebSocket) -> None:
    await websocket.accept()

    params = websocket.query_params
    call_id = params.get("callId") or "unknown"
    logger.info(
        "Media WebSocket: callId={} to={} from={} direction={} params={}",
        call_id,
        params.get("to"),
        params.get("from"),
        params.get("direction"),
        sorted(params.keys()),
    )
    customer_id = params.get("customerId")
    if customer_id:
        # Hook for a real integration: fetch this customer's context from your
        # own API here and seed the LLMContext before the first turn.
        logger.info("Caller customerId={}", customer_id)

    try:
        await run_bot(websocket, call_id)
    except WebSocketDisconnect:
        logger.info("WebSocket disconnected")
    except Exception as exc:
        logger.exception("Media WebSocket failed: {}", exc)
        try:
            await websocket.close()
        except RuntimeError:
            pass


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Temporary GSM2SIP inbound bot")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=7860)
    args = parser.parse_args()
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
