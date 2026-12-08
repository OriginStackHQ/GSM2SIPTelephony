import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  HttpClient,
  HttpResponseError,
  InjectHttpClient,
} from "@nestjs/http-client";
import {
  AriChannel,
  AriError,
  OriginateParams,
  RecordParams,
  SendMessageParams,
} from "./ari.types.js";
import { AppConfig } from "../../config/configuration.js";

type Query = Record<string, string | number | boolean | undefined>;

const recordQuery = (p: RecordParams): Query => ({
  name: p.name,
  format: p.format,
  maxDurationSeconds: p.maxDurationSeconds,
  maxSilenceSeconds: p.maxSilenceSeconds,
  ifExists: p.ifExists,
  beep: p.beep,
  terminateOn: p.terminateOn,
});

/** Thin REST wrapper over Asterisk ARI. No state. */
@Injectable()
export class AriClient {
  private readonly log = new Logger(AriClient.name);
  readonly app: string;

  constructor(
    @InjectHttpClient("ari") private readonly http: HttpClient,
    config: ConfigService<AppConfig, true>,
  ) {
    this.app = config.getOrThrow("ari.app", { infer: true });
  }

  private async request<T = unknown>(
    method: string,
    path: string,
    opts: { query?: Query; body?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    try {
      const res = await this.http.request<T>(path, {
        method,
        query: opts.query,
        ...(opts.body !== undefined ? { json: opts.body } : {}),
        timeout: opts.timeoutMs ?? 10_000,
        retry: false,
        redirect: "error",
      });
      return res.data;
    } catch (e) {
      if (e instanceof HttpResponseError) {
        const detail =
          typeof e.body === "string" ? e.body : JSON.stringify(e.body ?? "");
        throw new AriError(e.status, `${method} ${path}`, detail.slice(0, 300));
      }
      throw e;
    }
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

  /** `null` when the channel is already gone (404). */
  async getChannel(channelId: string): Promise<AriChannel | null> {
    try {
      return await this.request<AriChannel>(
        "GET",
        `/channels/${encodeURIComponent(channelId)}`,
      );
    } catch (e) {
      if (e instanceof AriError && e.status === 404) return null;
      throw e;
    }
  }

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

  /** Send DTMF to a live channel (used by the edge's `sendDTMF`). */
  sendDtmf(channelId: string, digits: string) {
    return this.request(
      "POST",
      `/channels/${encodeURIComponent(channelId)}/dtmf`,
      { query: { dtmf: digits } },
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

  // ---- recording ------------------------------------------------------

  /** Record a whole bridged call (both legs mixed) to `<name>.<format>`. */
  startBridgeRecording(bridgeId: string, p: RecordParams) {
    return this.request(
      "POST",
      `/bridges/${encodeURIComponent(bridgeId)}/record`,
      { query: recordQuery(p) },
    );
  }

  /** Record a single channel leg. */
  startChannelRecording(channelId: string, p: RecordParams) {
    return this.request(
      "POST",
      `/channels/${encodeURIComponent(channelId)}/record`,
      { query: recordQuery(p) },
    );
  }

  /** Stop a live recording by name (Asterisk then finalizes the file). */
  stopLiveRecording(name: string) {
    return this.quiet(
      this.request("POST", `/recordings/live/${encodeURIComponent(name)}/stop`),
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
