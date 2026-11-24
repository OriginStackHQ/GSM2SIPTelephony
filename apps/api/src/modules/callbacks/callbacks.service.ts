import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { HttpClient, InjectHttpClient } from "@nestjs/http-client";
import type { Application } from "@gsm2sip-telephony/database";
import { assertSafeUrl } from "@gsm2sip-telephony/telephony-common";
import { AppConfig } from "../../config/configuration.js";
import { CallbackSigner } from "./callback-signer.js";
import { encodeCallbackParams } from "./callback-format.js";
import type {
  CallbackCall,
  CallbackMethod,
  CallbackParams,
  CallbackTarget,
} from "./callback-types.js";

export type {
  CallbackCall,
  CallbackMethod,
  CallbackParams,
  CallbackTarget,
} from "./callback-types.js";
export { callbackTime } from "./callback-format.js";

/**
 * One encoder for every callback (`answerUrl`, `ringUrl`, `hangupUrl`, stream
 * `statusCallbackUrl`, `messageUrl`): `application/x-www-form-urlencoded` on
 * POST or the same fields as a query string on GET, with V3 signature headers.
 */
@Injectable()
export class CallbacksService {
  private readonly log = new Logger(CallbacksService.name);
  private readonly allowedHosts: string[];
  private readonly allowInsecure: boolean;

  constructor(
    @InjectHttpClient("callbacks") private readonly http: HttpClient,
    config: ConfigService<AppConfig, true>,
    private readonly signer: CallbackSigner,
  ) {
    this.allowedHosts = config.getOrThrow("security.allowedHosts", {
      infer: true,
    });
    this.allowInsecure = config.getOrThrow("security.allowInsecureWs", {
      infer: true,
    });
  }

  /** Fields shared by answer/ring/hangup callbacks. */
  base(call: CallbackCall, event: string): CallbackParams {
    return {
      From: call.fromNumber,
      To: call.toNumber,
      RequestUUID: call.callUuid,
      CallUUID: call.callUuid,
      Direction: call.direction,
      Event: event,
      CallStatus: call.callStatus,
    };
  }

  /** Decrypted per-application callback secret. */
  applicationSecret(app: Application | null): string | null {
    return this.signer.applicationSecret(app);
  }

  /**
   * Request an Answer URL and return the response so the caller can parse the
   * XML/JSON. Redirects are errors and the timeout is enforced.
   */
  answer(
    app: Application,
    method: CallbackMethod,
    url: string,
    params: CallbackParams,
    extraHeaders: Record<string, string>,
    timeoutMs: number,
  ): Promise<Response> {
    const signed = this.signer.sign(app, method, url, params);
    const headers: Record<string, string> = {
      ...extraHeaders,
      ...signed.headers,
    };
    if (method === "GET")
      return this.http
        .get<Response>(signed.url, {
          headers,
          redirect: "error",
          timeout: timeoutMs,
          retry: false,
          responseType: "response",
          throwOnHttpError: false,
        })
        .then((res) => res.data);

    const body = encodeCallbackParams(params);
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    return this.http
      .post<Response>(url, {
        headers,
        body,
        redirect: "error",
        timeout: timeoutMs,
        retry: false,
        responseType: "response",
        throwOnHttpError: false,
      })
      .then((res) => res.data);
  }

  /** Fire-and-forget `ringUrl`/`hangupUrl`/stream-status callback, 3 attempts. */
  notify(
    app: Application | null,
    target: CallbackTarget,
    params: CallbackParams,
    event: string,
  ): void {
    if (!target.url) return;
    void this.deliver(app, target.url, target.method ?? "POST", params, event);
  }

  private async deliver(
    app: Application | null,
    base: string,
    method: CallbackMethod,
    params: CallbackParams,
    event: string,
  ) {
    // `notify` is fire-and-forget: a malformed URL (new URL() in signV3) or a
    // signing failure must never become an unhandled rejection.
    try {
      await assertSafeUrl(
        base,
        "answer",
        { allowInsecure: this.allowInsecure },
        this.allowedHosts,
      );

      const signed = this.signer.sign(app, method, base, params);
      const headers: Record<string, string> = {
        "X-GSM-Event": event,
        ...signed.headers,
      };
      let body: string | undefined;
      if (method !== "GET") {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
        body = encodeCallbackParams(params);
      }
      const url = method === "GET" ? signed.url : base;

      const res = await this.http.request(url, {
        method,
        headers,
        body,
        redirect: "error",
        timeout: 5_000,
        retry: {
          attempts: 3,
          methods: ["GET", "POST"],
          backoff: {
            delay: "1s",
            factor: 4,
            maxDelay: "4s",
            jitter: "none",
          },
        },
        responseType: "response",
        throwOnHttpError: false,
      });
      await res.data.body?.cancel().catch(() => undefined);

      if (res.ok) return;
      const permanent =
        res.status >= 400 &&
        res.status < 500 &&
        res.status !== 408 &&
        res.status !== 429;
      this.log.warn(
        `callback ${event} -> ${base}: HTTP ${res.status}` +
          (permanent ? "; not retrying" : " after retries"),
      );
    } catch (e) {
      this.log.warn(
        `callback ${event} -> ${base}: ${(e as Error).message}; dropped`,
      );
    }
  }
}
