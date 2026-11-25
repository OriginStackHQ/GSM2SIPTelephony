import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type {
  Application,
  CallDirection,
  CallStatus,
} from "@gsm2sip-telephony/database";
import { AppConfig } from "../../config/configuration.js";
import {
  canonicalContentType,
  contentTypeProblem,
} from "../applications/content-type.js";
import { extraHeadersProblem, normalizeExtraHeaders } from "./extra-headers.js";
import { parseAnswer } from "./answer.js";
import { assertSafeUrl, urlShapeProblem } from "./safe-url.js";
import { CallbacksService } from "../callbacks/callbacks.service.js";

export interface ResolveContext {
  callUuid: string;
  fromNumber: string;
  toNumber: string;
  direction: CallDirection;
  callStatus: CallStatus;
  leg: "initial" | "transfer";
  extraHeaders?: string | null;
  previousApplicationId?: string;
}

export interface ResolvedTarget {
  codec: "ulaw";
  uri: string;
  extraHeaders: string | null;
  contentType: string;
  bidirectional: boolean;
  keepCallAlive: boolean;
  statusCallbackUrl?: string | null;
  statusCallbackMethod: "POST" | "GET";
  statusCallbackSecret?: string | null;
}

export class AnswerUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnswerUrlError";
  }
}

const MAX_ANSWER_BYTES = 100_000;

/** Append a query parameter without normalising the configured URL. */
function withQuery(url: string, key: string, value: string): string {
  if (!value) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

/**
 * Answer URL resolution. One request per application leg; the
 * response's `<Stream>`/JSON decides the media URL and overrides the application
 * defaults for this call.
 */
@Injectable()
export class AnswerUrlService {
  private readonly log = new Logger(AnswerUrlService.name);
  private readonly timeoutMs: number;
  private readonly allowedHosts: string[];
  private readonly allowInsecure: boolean;

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly callbacks: CallbacksService,
  ) {
    this.timeoutMs = config.getOrThrow("security.answerUrlTimeoutMs", {
      infer: true,
    });
    this.allowedHosts = config.getOrThrow("security.allowedHosts", {
      infer: true,
    });
    this.allowInsecure = config.getOrThrow("security.allowInsecureWs", {
      infer: true,
    });
  }

  async resolve(
    app: Application,
    ctx: ResolveContext,
  ): Promise<ResolvedTarget> {
    await this.assertUrl(app.answerUrl, "answer", "answerUrl");
    const extraHeaders =
      normalizeExtraHeaders(ctx.extraHeaders ?? app.extraHeaders) ?? "";
    const params = {
      ...this.callbacks.base(
        {
          callUuid: ctx.callUuid,
          fromNumber: ctx.fromNumber,
          toNumber: ctx.toNumber,
          direction: ctx.direction,
          callStatus: ctx.callStatus,
        },
        "StartApp",
      ),
      ALegUUID: ctx.callUuid,
      ApplicationId: app.id,
      Leg: ctx.leg,
      ...(ctx.previousApplicationId
        ? { PreviousApplicationId: ctx.previousApplicationId }
        : {}),
    };
    // The per-call context travels only in the answer_url query, matching
    // Plivo (which preserves the query string but does not forward custom form
    // fields).
    const answerUrl = withQuery(app.answerUrl, "ExtraHeaders", extraHeaders);

    const headers: Record<string, string> = {
      "X-GSM-Call-Id": ctx.callUuid,
      "X-GSM-Application-Id": app.id,
      "X-GSM-Leg": ctx.leg,
    };
    if (!app.callbackSecret && process.env.NODE_ENV === "production") {
      throw new AnswerUrlError(`application ${app.name} has no callbackSecret`);
    }

    const method = app.answerMethod ?? "POST";
    let res: Response;
    try {
      res = await this.callbacks.answer(
        app,
        method,
        answerUrl,
        params,
        headers,
        this.timeoutMs,
      );
    } catch (e) {
      throw new AnswerUrlError(
        `Answer URL request failed: ${(e as Error).message}`,
      );
    }
    if (!res.ok)
      throw new AnswerUrlError(`Answer URL returned HTTP ${res.status}`);

    const text = await res.text();
    if (Buffer.byteLength(text) > MAX_ANSWER_BYTES)
      throw new AnswerUrlError("Answer response is too large");

    let spec;
    try {
      spec = parseAnswer(text);
    } catch (e) {
      throw new AnswerUrlError(
        `Answer response is invalid: ${(e as Error).message}`,
      );
    }

    const codec = "ulaw" as const;

    await this.assertUrl(spec.uri, "media", "Answer URL uri");

    if (spec.contentType) {
      const problem = contentTypeProblem(spec.contentType);
      if (problem) throw new AnswerUrlError(problem);
    }

    const responseHeaders = spec.extraHeaders
      ? normalizeExtraHeaders(spec.extraHeaders)
      : null;
    if (spec.extraHeaders) {
      const problem = extraHeadersProblem(spec.extraHeaders);
      if (problem) throw new AnswerUrlError(problem);
    }
    if (spec.statusCallbackUrl) {
      const problem = urlShapeProblem(spec.statusCallbackUrl, "answer", {
        allowInsecure: this.allowInsecure,
      });
      if (problem) throw new AnswerUrlError(problem);
    }
    const resolved: ResolvedTarget = {
      codec,
      uri: spec.uri,
      extraHeaders:
        responseHeaders ??
        normalizeExtraHeaders(ctx.extraHeaders ?? app.extraHeaders),
      contentType: canonicalContentType(spec.contentType ?? app.contentType),
      bidirectional: spec.bidirectional ?? app.bidirectional,
      keepCallAlive: spec.keepCallAlive ?? app.keepCallAlive,
      statusCallbackUrl: spec.statusCallbackUrl ?? app.statusCallbackUrl,
      statusCallbackMethod:
        spec.statusCallbackMethod ?? app.statusCallbackMethod ?? "POST",
      statusCallbackSecret:
        (spec.statusCallbackUrl ?? app.statusCallbackUrl)
          ? this.callbacks.applicationSecret(app)
          : null,
    };
    this.log.debug(`resolved ${app.name} for ${ctx.callUuid}: ${codec}`);
    return resolved;
  }

  private async assertUrl(
    raw: string,
    kind: "answer" | "media",
    label: string,
  ) {
    try {
      await assertSafeUrl(
        raw,
        kind,
        { allowInsecure: this.allowInsecure },
        this.allowedHosts,
      );
    } catch (e) {
      throw new AnswerUrlError(`${label}: ${(e as Error).message}`);
    }
  }
}
