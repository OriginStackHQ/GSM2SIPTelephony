import { randomUUID } from "crypto";
import WebSocket, { type RawData } from "ws";
import { signV3 } from "@gsm2sip-telephony/callback-signature";
import { config } from "./config.js";
import { log } from "./log.js";
import { assertSafeCallbackUrl } from "./safe-target.js";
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
  type Grant,
} from "./wire.js";

function targetUrl(grant: Grant): string {
  return grant.uri;
}

export class Relay {
  private readonly target: WebSocket;
  private asterisk: WebSocket;
  private readonly grant: Grant;
  private readonly streamId = randomUUID();
  private started = false;
  private sequence = 1;
  private chunk = 0;
  private paused = false;
  private targetClosed = false;
  private asteriskClosed = false;
  private failed = false;
  private stopped = false;
  private playing = false;
  private frameSize = frameSizeFor();
  private disposed = false;
  private readonly startedAt = Date.now();
  private toTarget: (string | Buffer)[] = [];
  private outbound: { at: number; data: Buffer }[] = [];
  private reattachTimer?: NodeJS.Timeout;

  // Bound once so a replaced socket's handlers can be detached.
  private readonly onAsteriskMessage = (data: RawData, isBinary: boolean) =>
    this.fromAsterisk(data, isBinary);
  private readonly onAsteriskError = (e: Error) =>
    log(`asterisk error for ${this.grant.callId}: ${e.message}`);
  private readonly onAsteriskClose = (code: number, reason: Buffer) => {
    if (this.asteriskClosed) return;
    this.asteriskClosed = true;
    log(
      `asterisk closed for call ${this.grant.callId}: code=${code} reason=${reason.toString()}`,
    );
    // A normal close (1000/1001) means the call leg ended (caller hung up or
    // the API finalized the call). Close the bot WebSocket now. An abnormal
    // close keeps the reattach window for a transient Asterisk reconnect.
    if (!this.grant.keepCallAlive || code === 1000 || code === 1001) {
      this.target.close(1000, "asterisk closed");
    } else if (!this.targetClosed) {
      this.reattachTimer = setTimeout(() => {
        this.target.close(1000, "asterisk not reattached");
      }, 30_000);
    }
    this.finish();
  };

  constructor(
    asterisk: WebSocket,
    grant: Grant,
    private readonly query: URLSearchParams,
    private readonly onDispose: () => void,
    early: { data: RawData; isBinary: boolean }[] = [],
  ) {
    this.grant = grant;
    this.frameSize = frameSizeFor();
    this.asterisk = asterisk;
    this.target = this.connectTarget();
    this.attachAsterisk(asterisk, early);
    this.target.on("open", () => {
      log(`target connected for call ${grant.callId}`);
      // The bot expects `start` before any `media` or status callback.
      this.sendStart();
      this.flushToTarget();
      void this.status("started");
    });
    this.target.on("message", (data, isBinary) =>
      this.fromTarget(data, isBinary),
    );
    this.target.on("error", (e) => {
      log(`target error for ${grant.callId}: ${e.message}`);
      this.failed = true;
      void this.status("failed", "connection_failed");
      if (!this.grant.keepCallAlive) this.asterisk.close(1011, "target failed");
    });
    this.target.on("close", (code) => {
      if (this.targetClosed) return;
      this.targetClosed = true;
      if (!this.failed && !this.stopped) {
        this.stopped = true;
        void this.status("stopped", "completed");
      }
      // A graceful close (1000) means the bot ended the conversation, whatever
      // framework it uses (Pipecat, LiveKit, custom). Close the call leg now.
      // An abnormal close keeps the reattach window for transfers/reconnects.
      if (!this.grant.keepCallAlive || code === 1000) {
        this.asterisk.close(1000, "target closed");
      }
      this.finish();
    });
  }

  canReattach() {
    return (
      !this.disposed &&
      !this.targetClosed &&
      this.target.readyState === WebSocket.OPEN
    );
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.reattachTimer) clearTimeout(this.reattachTimer);
    this.target.close(1001, "shutdown");
    this.asterisk.close(1001, "shutdown");
    this.onDispose();
  }

  private connectTarget(): WebSocket {
    const opts: WebSocket.ClientOptions = {
      handshakeTimeout: config.connectTimeoutMs,
      maxPayload: config.maxMessageBytes,
    };
    return new WebSocket(targetUrl(this.grant), opts);
  }

  attachAsterisk(
    ws: WebSocket,
    early: { data: RawData; isBinary: boolean }[] = [],
  ) {
    if (this.reattachTimer) clearTimeout(this.reattachTimer);
    if (this.asterisk !== ws) {
      // Retire the previous socket's handlers: its late close must not end the new leg.
      this.asterisk.removeListener("message", this.onAsteriskMessage);
      this.asterisk.removeListener("close", this.onAsteriskClose);
      this.asterisk.removeListener("error", this.onAsteriskError);
      this.asterisk.terminate();
    }
    this.asterisk = ws;
    this.asteriskClosed = false;
    ws.addListener("message", this.onAsteriskMessage);
    for (const m of early) this.fromAsterisk(m.data, m.isBinary);
    ws.addListener("close", this.onAsteriskClose);
    ws.addListener("error", this.onAsteriskError);
  }

  private finish() {
    if (this.disposed) return;
    if (!this.targetClosed || !this.asteriskClosed) return;
    this.disposed = true;
    if (this.reattachTimer) clearTimeout(this.reattachTimer);
    this.onDispose();
  }

  private sendToTarget(payload: string | Buffer) {
    if (this.target.readyState === WebSocket.OPEN) {
      this.target.send(payload);
      return;
    }
    if (this.toTarget.length > 512) this.toTarget.shift();
    this.toTarget.push(payload);
  }

  private sendToAsterisk(payload: string | Buffer) {
    if (this.asterisk.readyState !== WebSocket.OPEN) return false;
    this.asterisk.send(payload);
    return true;
  }

  private flushToTarget() {
    const queued = this.toTarget;
    this.toTarget = [];
    // Re-check readiness per frame: the target can close mid-flush.
    for (const p of queued) this.sendToTarget(p);
  }

  private sendStart() {
    if (this.started) return;
    this.started = true;
    this.sendToTarget(
      JSON.stringify(
        startEvent({
          callId: this.grant.callId,
          streamId: this.streamId,
          accountId: this.grant.applicationId,
          extraHeaders: toWireHeaders(this.grant.extraHeaders),
        }),
      ),
    );
  }

  private sendMedia(frame: Buffer) {
    if (!this.started) this.sendStart();
    this.sendToTarget(
      JSON.stringify(
        mediaEvent({
          streamId: this.streamId,
          sequenceNumber: ++this.sequence,
          chunk: this.chunk++,
          timestamp: Date.now(),
          payload: frame.toString("base64"),
          extraHeaders: toWireHeaders(this.grant.extraHeaders),
        }),
      ),
    );
  }

  private fromAsterisk(data: RawData, isBinary: boolean) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    if (isBinary) {
      this.sendMedia(buf);
      return;
    }
    const control = parseAsteriskControl(buf.toString("utf8"));
    if (!control) return;
    switch (control.type) {
      case "MEDIA_START":
        if (control.frameSize && Number.isFinite(control.frameSize))
          this.frameSize = Math.max(1, Math.floor(control.frameSize));
        this.sendStart();
        break;
      case "DTMF_END":
        if (control.digit) {
          this.sendStart();
          this.sendToTarget(
            JSON.stringify(
              dtmfEvent({
                streamId: this.streamId,
                sequenceNumber: ++this.sequence,
                digit: control.digit,
                timestamp: Date.now(),
                extraHeaders: toWireHeaders(this.grant.extraHeaders),
              }),
            ),
          );
        }
        break;
      case "MEDIA_XOFF":
        this.paused = true;
        break;
      case "MEDIA_XON":
        this.paused = false;
        this.flushOutbound();
        break;
      case "MEDIA_MARK_PROCESSED":
        this.sendToTarget(
          JSON.stringify({
            event: "playedStream",
            sequenceNumber: ++this.sequence,
            streamId: this.streamId,
            name: control.correlationId ?? "",
          }),
        );
        break;
      default:
        break;
    }
  }

  private fromTarget(data: RawData, isBinary: boolean) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    if (isBinary) return;
    const event = parseTargetEvent(buf.toString("utf8"));
    if (!event) return;
    switch (event.type) {
      case "playAudio":
        this.playAudio(event);
        break;
      case "clearAudio":
        // FLUSH clears the queue and bulk transfer but emits no MEDIA_XON, so
        // clear the edge's own paused/buffering state too.
        this.sendToAsterisk(JSON.stringify({ command: "FLUSH_MEDIA" }));
        this.paused = false;
        this.playing = false;
        this.outbound = [];
        this.sendToTarget(
          JSON.stringify({
            event: "clearedAudio",
            sequenceNumber: ++this.sequence,
            streamId: this.streamId,
          }),
        );
        break;
      case "checkpoint": {
        const correlation = event.name ?? randomUUID();
        this.sendToAsterisk(
          JSON.stringify({
            command: "STOP_MEDIA_BUFFERING",
            correlation_id: correlation,
          }),
        );
        this.sendToAsterisk(
          JSON.stringify({
            command: "MARK_MEDIA",
            correlation_id: correlation,
          }),
        );
        this.playing = false;
        break;
      }
      case "sendDTMF":
        void this.sendDtmf(event.digits);
        break;
      case "hangup":
        // The bot asked to end the call: close the call leg, not just the
        // media WebSocket.
        this.asterisk.close(1000, "target hangup");
        break;
      default:
        break;
    }
  }

  private playAudio(event: {
    contentType?: string;
    sampleRate?: number;
    payload?: string;
  }) {
    if (!this.grant.bidirectional) return;
    if (!event.payload || !isMulaw(event.contentType, event.sampleRate)) return;
    const audio = Buffer.from(event.payload, "base64");
    if (!audio.length) return;
    if (!this.playing) {
      this.playing = true;
      this.sendToAsterisk(JSON.stringify({ command: "START_MEDIA_BUFFERING" }));
    }
    if (this.paused) {
      const cutoff = Date.now() - config.queueMs;
      this.outbound = this.outbound.filter((x) => x.at >= cutoff);
      for (const chunk of chunkAudio(audio, this.frameSize))
        this.outbound.push({ at: Date.now(), data: chunk });
      return;
    }
    for (const chunk of chunkAudio(audio, this.frameSize))
      this.sendToAsterisk(chunk);
  }

  private flushOutbound() {
    const cutoff = Date.now() - config.queueMs;
    const queued = this.outbound.filter((x) => x.at >= cutoff);
    this.outbound = [];
    for (const x of queued) this.sendToAsterisk(x.data);
  }

  private async sendDtmf(digits: string) {
    if (!/^[0-9*#A-Da-d]{1,64}$/.test(digits)) return;
    try {
      const res = await fetch(
        `${config.apiInternalUrl}/internal/calls/${encodeURIComponent(this.grant.callId)}/dtmf`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-edge-token": config.edgeToken,
          },
          body: JSON.stringify({ digits }),
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        log(`sendDTMF failed for ${this.grant.callId}: HTTP ${res.status}`);
      }
    } catch (e) {
      log(`sendDTMF failed for ${this.grant.callId}: ${(e as Error).message}`);
    }
  }

  private async status(event: string, reason?: string) {
    const url = this.grant.statusCallbackUrl;
    if (!url) return;
    try {
      await assertSafeCallbackUrl(
        url,
        config.allowedHosts,
        config.allowInsecureWs,
      );
    } catch (e) {
      log(
        `status callback for ${this.grant.callId} rejected: ${(e as Error).message}`,
      );
      return;
    }
    const params = new URLSearchParams({
      CallUUID: this.grant.callId,
      StreamID: this.streamId,
      Event: event,
      Timestamp: new Date().toISOString(),
      From: this.query.get("fromNumber") ?? "",
      To: this.query.get("toNumber") ?? "",
      Direction: this.query.get("direction") ?? "",
    });
    if (reason) params.set("StatusReason", reason);
    if (event === "stopped" || event === "failed")
      params.set(
        "Duration",
        String(Math.round((Date.now() - this.startedAt) / 1000)),
      );
    try {
      const method = this.grant.statusCallbackMethod ?? "POST";
      const signed = this.grant.statusCallbackSecret
        ? signV3({
            method,
            url,
            params,
            secret: this.grant.statusCallbackSecret,
          })
        : { url, headers: {} };
      const headers: Record<string, string> = { ...signed.headers };
      if (method === "POST")
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      await fetch(method === "GET" ? signed.url : url, {
        method,
        headers,
        ...(method === "POST" ? { body: params.toString() } : {}),
        // A redirect would bypass the SSRF check above.
        redirect: "error",
        signal: AbortSignal.timeout(config.statusTimeoutMs),
      });
    } catch (e) {
      log(`status callback ${event} failed: ${(e as Error).message}`);
    }
  }
}
