import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import WebSocket from "ws";
import { AriEventBase } from "./ari.types.js";
import { AppConfig } from "../../config/configuration.js";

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
  connected = false;

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly bus: EventEmitter2,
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
      this.bus.emit("ari.connected");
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

    ws.on("error", (e) => this.log.warn(`ARI WebSocket error: ${e.message}`));

    ws.on("close", () => {
      this.connected = false;
      if (this.closing) return;
      const delay = Math.min(15_000, 500 * 2 ** this.retry++);
      this.log.warn(`ARI event stream closed; reconnecting in ${delay} ms`);
      this.timer = setTimeout(() => this.connect(), delay);
    });
  }
}
