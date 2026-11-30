import {
  DEFAULT_CONTENT_TYPE,
  isMulaw,
  toWireHeaders as toWireHeadersCommon,
} from "@gsm2sip-telephony/telephony-common";

export { DEFAULT_CONTENT_TYPE, isMulaw };

/** Internal `a=1,b=2` -> wire `a=1;b=2`; undefined when empty. */
export const toWireHeaders = (
  internal: string | null | undefined,
): string | undefined => toWireHeadersCommon(internal) ?? undefined;

export interface Grant {
  callId: string;
  /** Application uuid for inbound/transfer; null for outbound. */
  applicationId: string | null;
  uri: string;
  extraHeaders: string | null;
  contentType: string | null;
  codec: "ulaw";
  bidirectional: boolean;
  keepCallAlive: boolean;
  statusCallbackUrl: string | null;
  statusCallbackMethod: "POST" | "GET" | null;
  statusCallbackSecret: string | null;
}

export const mediaFormat = () => ({
  encoding: "audio/x-mulaw",
  sampleRate: 8000,
});

/** 20 ms of 8 kHz μ-law audio. */
export const frameSizeFor = () => 160;

export function chunkAudio(audio: Buffer, frameSize: number): Buffer[] {
  const size = Math.max(1, Math.floor(frameSize) || 160);
  const chunks: Buffer[] = [];
  for (let i = 0; i < audio.length; i += size)
    chunks.push(audio.subarray(i, Math.min(i + size, audio.length)));
  return chunks;
}

export interface StartInput {
  callId: string;
  streamId: string;
  /** Application uuid for inbound/transfer; null for outbound. */
  accountId: string | null;
  extraHeaders?: string;
}

export function startEvent(input: StartInput) {
  return {
    event: "start",
    sequenceNumber: 1,
    start: {
      callId: input.callId,
      streamId: input.streamId,
      // The schema requires a string; outbound calls have no application.
      accountId: input.accountId ?? "",
      tracks: ["inbound"],
      mediaFormat: mediaFormat(),
    },
    ...(input.extraHeaders ? { extra_headers: input.extraHeaders } : {}),
  };
}

export interface MediaInput {
  streamId: string;
  sequenceNumber: number;
  chunk: number;
  timestamp: number;
  payload: string;
  extraHeaders?: string;
}

export function mediaEvent(input: MediaInput) {
  return {
    event: "media",
    sequenceNumber: input.sequenceNumber,
    streamId: input.streamId,
    media: {
      track: "inbound",
      timestamp: String(input.timestamp),
      chunk: input.chunk,
      payload: input.payload,
    },
    ...(input.extraHeaders ? { extra_headers: input.extraHeaders } : {}),
  };
}

export function dtmfEvent(input: {
  streamId: string;
  sequenceNumber: number;
  digit: string;
  timestamp: number;
  extraHeaders?: string;
}) {
  return {
    event: "dtmf",
    sequenceNumber: input.sequenceNumber,
    streamId: input.streamId,
    dtmf: {
      track: "inbound",
      digit: input.digit,
      timestamp: String(input.timestamp),
    },
    ...(input.extraHeaders ? { extra_headers: input.extraHeaders } : {}),
  };
}

export type TargetEvent =
  | {
      type: "playAudio";
      contentType?: string;
      sampleRate?: number;
      payload?: string;
    }
  | { type: "clearAudio" }
  | { type: "checkpoint"; name?: string }
  | { type: "sendDTMF"; digits: string }
  | { type: "hangup" }
  | { type: "unknown"; name: string };

/** chan_websocket drops TEXT frames over 128 bytes; keep the STOP/MARK commands within it. */
export const MAX_CORRELATION = 64;
const MAX_CONTROL_FRAME_BYTES = 128;
const STOP_COMMAND = "STOP_MEDIA_BUFFERING";

/** Largest prefix of `raw` whose STOP_MEDIA_BUFFERING command fits the 128-byte frame. */
function capCorrelation(raw: string): string {
  let name = "";
  let chars = 0;
  for (const ch of raw) {
    if (chars >= MAX_CORRELATION) break;
    const next = name + ch;
    const frame = JSON.stringify({
      command: STOP_COMMAND,
      correlation_id: next,
    });
    if (Buffer.byteLength(frame) > MAX_CONTROL_FRAME_BYTES) break;
    name = next;
    chars++;
  }
  return name;
}

/** Parse a target text frame (wire JSON). Unknown events are ignored by the relay. */
export function parseTargetEvent(raw: string): TargetEvent | null {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  const event = String(msg.event ?? "").toLowerCase();
  switch (event) {
    case "playaudio": {
      const media = (msg.media ?? {}) as Record<string, unknown>;
      return {
        type: "playAudio",
        contentType:
          typeof media.contentType === "string" ? media.contentType : undefined,
        sampleRate: Number(media.sampleRate),
        payload: typeof media.payload === "string" ? media.payload : undefined,
      };
    }
    case "clearaudio":
      return { type: "clearAudio" };
    case "checkpoint":
      return {
        type: "checkpoint",
        name:
          typeof msg.name === "string" ? capCorrelation(msg.name) : undefined,
      };
    case "senddtmf": {
      const digits =
        typeof msg.dtmf === "string"
          ? msg.dtmf
          : typeof msg.digits === "string"
            ? msg.digits
            : "";
      return { type: "sendDTMF", digits };
    }
    case "hangup":
      return { type: "hangup" };
    default:
      return { type: "unknown", name: event || "empty" };
  }
}

export interface AsteriskControl {
  type: string;
  digit?: string;
  correlationId?: string;
  frameSize?: number;
  format?: string;
  timestamp?: number;
}

/** chan_websocket JSON control (`event` or `type`, tolerant across 22.x). */
export function parseAsteriskControl(raw: string): AsteriskControl | null {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  const type = String(msg.event ?? msg.type ?? "").toUpperCase();
  if (!type) return null;
  const dtmf = (msg.dtmf ?? {}) as Record<string, unknown>;
  const mark = (msg.mark ?? {}) as Record<string, unknown>;
  const frameSize = Number(
    msg.optimal_frame_size ?? msg.optimalFrameSize ?? msg.frame_size ?? 0,
  );
  return {
    type,
    digit:
      typeof msg.digit === "string"
        ? msg.digit
        : typeof dtmf.digit === "string"
          ? dtmf.digit
          : undefined,
    correlationId:
      typeof msg.correlation_id === "string"
        ? msg.correlation_id
        : typeof msg.correlationId === "string"
          ? msg.correlationId
          : typeof mark.correlation_id === "string"
            ? mark.correlation_id
            : undefined,
    frameSize: frameSize > 0 ? frameSize : undefined,
    format: typeof msg.format === "string" ? msg.format : undefined,
    timestamp: typeof msg.timestamp === "number" ? msg.timestamp : undefined,
  };
}
