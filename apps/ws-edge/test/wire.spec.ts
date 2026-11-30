import {
  chunkAudio,
  dtmfEvent,
  frameSizeFor,
  isMulaw,
  mediaEvent,
  parseAsteriskControl,
  parseTargetEvent,
  startEvent,
  toWireHeaders,
} from "../src/wire.js";

describe("wire contract", () => {
  it("emits a start payload with the platform call and application ids", () => {
    expect(
      startEvent({
        callId: "c-1",
        streamId: "s-1",
        accountId: "a-1",
        extraHeaders: "customerId=12345;language=es",
      }),
    ).toEqual({
      event: "start",
      sequenceNumber: 1,
      start: {
        callId: "c-1",
        streamId: "s-1",
        accountId: "a-1",
        tracks: ["inbound"],
        mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000 },
      },
      extra_headers: "customerId=12345;language=es",
    });
  });

  it("uses an empty accountId when an outbound call has no application", () => {
    expect(
      startEvent({
        callId: "c-1",
        streamId: "s-1",
        accountId: null,
      }),
    ).toMatchObject({
      start: { accountId: "" },
    });
  });

  it("base64-encodes media and keeps the wire field names", () => {
    const ev = mediaEvent({
      streamId: "s-1",
      sequenceNumber: 2,
      chunk: 1,
      timestamp: 1705312200000,
      payload: Buffer.from([1, 2, 3]).toString("base64"),
      extraHeaders: "a=b",
    });
    expect(ev.media).toEqual({
      track: "inbound",
      timestamp: "1705312200000",
      chunk: 1,
      payload: "AQID",
    });
    expect(ev.extra_headers).toBe("a=b");
  });

  it("emits dtmf without extra headers when none are set", () => {
    expect(
      dtmfEvent({
        streamId: "s-1",
        sequenceNumber: 3,
        digit: "5",
        timestamp: 1,
      }),
    ).toEqual({
      event: "dtmf",
      sequenceNumber: 3,
      streamId: "s-1",
      dtmf: { track: "inbound", digit: "5", timestamp: "1" },
    });
  });

  it("accepts bare and parameterised 8 kHz mulaw only", () => {
    expect(isMulaw("audio/x-mulaw", 8000)).toBe(true);
    expect(isMulaw("audio/x-mulaw;rate=8000", 8000)).toBe(true);
    expect(isMulaw("audio/x-l16", 8000)).toBe(false);
    expect(isMulaw("audio/x-mulaw", 16000)).toBe(false);
  });

  it("converts internal headers to wire separators", () => {
    expect(toWireHeaders("a=1,b=2")).toBe("a=1;b=2");
    expect(toWireHeaders(null)).toBeUndefined();
  });

  it("uses 20 ms frame sizes", () => {
    expect(frameSizeFor()).toBe(160);
  });

  it("splits audio into optimal frames and keeps the remainder", () => {
    const audio = Buffer.alloc(400, 1);
    const chunks = chunkAudio(audio, 160);
    expect(chunks.map((c) => c.length)).toEqual([160, 160, 80]);
    expect(Buffer.concat(chunks)).toEqual(audio);
    expect(chunkAudio(Buffer.alloc(320), 160).map((c) => c.length)).toEqual([
      160, 160,
    ]);
    expect(chunkAudio(Buffer.alloc(10), 0).map((c) => c.length)).toEqual([10]);
  });
});

describe("target events", () => {
  it("parses playAudio with the bare content type", () => {
    expect(
      parseTargetEvent(
        JSON.stringify({
          event: "playAudio",
          media: {
            contentType: "audio/x-mulaw",
            sampleRate: 8000,
            payload: "AQID",
          },
        }),
      ),
    ).toEqual({
      type: "playAudio",
      contentType: "audio/x-mulaw",
      sampleRate: 8000,
      payload: "AQID",
    });
  });

  it("parses sendDTMF, checkpoint and clearAudio", () => {
    expect(parseTargetEvent('{"event":"sendDTMF","dtmf":"123#"}')).toEqual({
      type: "sendDTMF",
      digits: "123#",
    });
    expect(parseTargetEvent('{"event":"checkpoint","name":"done"}')).toEqual({
      type: "checkpoint",
      name: "done",
    });
    expect(parseTargetEvent('{"event":"clearAudio"}')).toEqual({
      type: "clearAudio",
    });
  });

  it("caps checkpoint names so the MARK command fits Asterisk's 128-byte TEXT frame", () => {
    const long = "x".repeat(200);
    expect(
      parseTargetEvent(JSON.stringify({ event: "checkpoint", name: long })),
    ).toEqual({ type: "checkpoint", name: "x".repeat(64) });
  });

  it("returns null for non-JSON frames", () => {
    expect(parseTargetEvent("hello")).toBeNull();
  });
});

describe("asterisk control", () => {
  it("reads event/type and the mark correlation id", () => {
    expect(
      parseAsteriskControl(
        JSON.stringify({
          event: "MEDIA_MARK_PROCESSED",
          mark: { correlation_id: "greet" },
        }),
      ),
    ).toMatchObject({ type: "MEDIA_MARK_PROCESSED", correlationId: "greet" });
    expect(
      parseAsteriskControl(JSON.stringify({ type: "DTMF_END", digit: "9" })),
    ).toMatchObject({ type: "DTMF_END", digit: "9" });
  });
});
