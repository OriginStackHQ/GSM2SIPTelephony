import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  EventEmitter2,
  EventEmitterReadinessWatcher,
} from "@nestjs/event-emitter";
import WebSocket from "ws";
import { AriEventBase } from "./ari.types.js";
import { AppConfig } from "../../config/configuration.js";

/** Long backoff after an ARI 401/403; credentials need an operator fix. */
const ARI_AUTH_RETRY_MS = 60_000;

/**
 * Holds the ARI event WebSocket open (with backoff reconnect) and re-emits each
 * event on the Nest event bus as `ari.<EventType>`; `ari.connected` fires after
 * every (re)connect so subscribers can restore their endpoint subscriptions.
 */
@Injectable()
export class AriEventsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(AriEventsService.name);
  private ws?: WebSocket;
  private retry = 0;
  private closing = false;
  private timer?: NodeJS.Timeout;
  /** Set when the last handshake was rejected with 401/403. */
  private authFailed = false;
  connected = false;

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly bus: EventEmitter2,
    private readonly readiness: EventEmitterReadinessWatcher,
  ) {}

  onModuleInit() {
    this.connect();
  }

  onModuleDestroy() {
    this.closing = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }

  private connect() {
    const base = this.config
      .getOrThrow("ari.url", { infer: true })
      .replace(/^http/, "ws");
    const q = new URLSearchParams({
      app: this.config.getOrThrow("ari.app", { infer: true }),
      api_key: `${this.config.getOrThrow("ari.user", { infer: true })}:${this.config.getOrThrow("ari.password", { infer: true })}`,
    });
    const ws = new WebSocket(`${base}/ari/events?${q}`);
    this.ws = ws;

    ws.on("open", () => {
      this.retry = 0;
      this.connected = true;
      this.log.log("ARI event stream connected");
      // The socket can open before @OnEvent listeners are registered (during
      // onApplicationBootstrap). Wait for readiness so `ari.connected` is not
      // lost and every endpoint subscription is restored.
      void this.readiness
        .waitUntilReady()
        .then(() => this.bus.emit("ari.connected"))
        .catch((e) =>
          this.log.warn(`event readiness failed: ${(e as Error).message}`),
        );
    });

    ws.on("message", (raw) => {
      let ev: AriEventBase;
      try {
        ev = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.bus.emit(`ari.${ev.type}`, ev);
    });

    ws.on("unexpected-response", (_req, res) => {
      if (res.statusCode === 401 || res.statusCode === 403) {
        this.authFailed = true;
        this.log.error(
          `ARI event stream rejected: HTTP ${res.statusCode} (check ARI_USER/ARI_PASSWORD)`,
        );
      } else {
        this.log.error(`ARI event stream rejected: HTTP ${res.statusCode}`);
      }
      res.resume();
    });

    ws.on("error", (e) => this.log.warn(`ARI WebSocket error: ${e.message}`));

    ws.on("close", () => {
      this.connected = false;
      if (this.closing) return;
      const authFailed = this.authFailed;
      this.authFailed = false;
      // Bad credentials will not fix themselves; retry slowly instead of
      // hammering Asterisk (and the logs) every few seconds.
      const delay = authFailed
        ? ARI_AUTH_RETRY_MS
        : Math.min(15_000, 500 * 2 ** this.retry++);
      this.log.warn(
        authFailed
          ? `ARI event stream rejected (check ARI_USER/ARI_PASSWORD); retrying in ${delay / 1000}s`
          : `ARI event stream closed; reconnecting in ${delay} ms`,
      );
      this.timer = setTimeout(() => this.connect(), delay);
    });
  }
}
