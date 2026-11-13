import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  AriChannel,
  AriError,
  OriginateParams,
  SendMessageParams,
} from "./ari.types.js";
import { AppConfig } from "../../config/configuration.js";

type Query = Record<string, string | number | boolean | undefined>;

/** Thin REST wrapper over Asterisk ARI. No state. */
@Injectable()
export class AriClient {
  private readonly log = new Logger(AriClient.name);
  private readonly base: string;
  private readonly auth: string;
  readonly app: string;

  constructor(config: ConfigService<AppConfig, true>) {
    this.base = `${config.getOrThrow("ari.url", { infer: true })}/ari`;
    this.app = config.getOrThrow("ari.app", { infer: true });
    const user = config.getOrThrow("ari.user", { infer: true });
    const pass = config.getOrThrow("ari.password", { infer: true });
    this.auth = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
  }

  private async request<T = unknown>(
    method: string,
    path: string,
    opts: { query?: Query; body?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const res = await fetch(url, {
      method,
      headers: { Authorization: this.auth, "Content-Type": "application/json" },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    const text = await res.text();
    if (!res.ok)
      throw new AriError(res.status, `${method} ${path}`, text.slice(0, 300));
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Run a cleanup call; a 404 just means the object is already gone. */
  private async quiet(p: Promise<unknown>): Promise<void> {
    try {
      await p;
    } catch (e) {
      if (e instanceof AriError && e.status === 404) return;
      this.log.warn(`cleanup failed: ${(e as Error).message}`);
    }
  }

  // ---- channels -------------------------------------------------------

  originate(p: OriginateParams): Promise<AriChannel> {
    return this.request<AriChannel>("POST", "/channels", {
      query: {
        endpoint: p.endpoint,
        app: p.app,
        appArgs: p.appArgs,
        callerId: p.callerId,
        timeout: p.timeout,
        channelId: p.channelId,
      },
      body: p.variables ? { variables: p.variables } : undefined,
      timeoutMs: 20_000,
    });
  }

  ring(channelId: string) {
    return this.quiet(
      this.request("POST", `/channels/${encodeURIComponent(channelId)}/ring`),
    );
  }

  answer(channelId: string) {
    return this.request(
      "POST",
      `/channels/${encodeURIComponent(channelId)}/answer`,
    );
  }

  /** reasonCode is a Q.850 cause (16 normal, 17 busy, 21 rejected, 38 network down). */
  hangup(channelId: string, reasonCode?: number) {
    return this.quiet(
      this.request("DELETE", `/channels/${encodeURIComponent(channelId)}`, {
        query: { reason_code: reasonCode },
      }),
    );
  }

  // ---- bridges --------------------------------------------------------

  createBridge(name: string): Promise<{ id: string }> {
    return this.request("POST", "/bridges", {
      query: { type: "mixing", name },
    });
  }

  addToBridge(bridgeId: string, channelIds: string[]) {
    return this.request(
      "POST",
      `/bridges/${encodeURIComponent(bridgeId)}/addChannel`,
      {
        query: { channel: channelIds.join(",") },
      },
    );
  }

  removeFromBridge(bridgeId: string, channelId: string) {
    return this.quiet(
      this.request(
        "POST",
        `/bridges/${encodeURIComponent(bridgeId)}/removeChannel`,
        {
          query: { channel: channelId },
        },
      ),
    );
  }

  destroyBridge(bridgeId: string) {
    return this.quiet(
      this.request("DELETE", `/bridges/${encodeURIComponent(bridgeId)}`),
    );
  }

  // ---- applications / endpoints / messaging ----------------------------

  /** eventSource e.g. "endpoint:PJSIP/1001". Needed to receive TextMessageReceived. */
  subscribe(eventSource: string) {
    return this.request(
      "POST",
      `/applications/${encodeURIComponent(this.app)}/subscription`,
      {
        query: { eventSource },
      },
    );
  }

  /** Out-of-dialog SIP MESSAGE. `variables` become SIP headers (X-SMS-*). */
  sendMessage(p: SendMessageParams) {
    return this.request("PUT", "/endpoints/sendMessage", {
      query: { to: p.to, from: p.from, body: p.body },
      body: p.variables ? { variables: p.variables } : undefined,
    });
  }

  async getEndpointState(
    tech: string,
    resource: string,
  ): Promise<string | null> {
    try {
      const ep = await this.request<{ state: string }>(
        "GET",
        `/endpoints/${tech}/${encodeURIComponent(resource)}`,
      );
      return ep.state;
    } catch {
      return null;
    }
  }

  // ---- asterisk ---------------------------------------------------------

  ping() {
    return this.request("GET", "/asterisk/info", {
      query: { only: "status" },
      timeoutMs: 3_000,
    });
  }

  reloadModule(name: string) {
    return this.quiet(
      this.request("PUT", `/asterisk/modules/${encodeURIComponent(name)}`),
    );
  }
}
