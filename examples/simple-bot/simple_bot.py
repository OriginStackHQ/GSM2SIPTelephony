"""Inbound media bot for the GSM2SIPTelephony stack.

Speaks the audio streaming contract the stack uses: an Answer URL that
returns ``<Response><Stream>`` and a μ-law 8 kHz media WebSocket handled by
``PlivoFrameSerializer``. Point the application's Answer URL at
``http://host.docker.internal:7860/answer``.

    uv run simple_bot.py            # or: uv run python simple_bot.py --port 7860
"""

import argparse
import os
import uuid
from urllib.parse import parse_qsl, urlencode
from xml.sax.saxutils import escape

import uvicorn
from dotenv import load_dotenv
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import Response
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


def parse_extra_headers(raw: str | None) -> dict[str, str]:
    """Parse the ``key1=value1,key2=value2`` bot context the stack forwards."""
    if not raw:
        return {}
    headers: dict[str, str] = {}
    for item in raw.split(","):
        key, sep, value = item.partition("=")
        if sep and key.strip():
            headers[key.strip()] = value.strip()
    return headers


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
    query = urlencode(
        {
            "callId": call_id,
            "from": form.get("From") or "",
            "to": form.get("To") or "",
            "direction": form.get("Direction") or "",
            "extraHeaders": form.get("ExtraHeaders") or "",
        }
    )
    ws_url = f"ws://{host}/ws?{query}"
    logger.info("Answer for call {}: {}", call_id, ws_url)

    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">
    {escape(ws_url)}
  </Stream>
</Response>"""
    return Response(content=xml, media_type="application/xml")


@app.api_route("/hangup", methods=["GET", "POST"])
async def hangup(request: Request) -> Response:
    """Hangup URL: acknowledge the end-of-call callback."""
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
    extra_headers = parse_extra_headers(params.get("extraHeaders"))
    logger.info(
        "Media WebSocket: callId={} to={} from={} direction={} extraHeaders={}",
        call_id,
        params.get("to"),
        params.get("from"),
        params.get("direction"),
        extra_headers,
    )
    customer_id = extra_headers.get("customerId")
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
