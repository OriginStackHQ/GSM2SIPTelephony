import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { CallDirection, CallStatus } from "@gsm2sip-telephony/database";
import { AppConfig } from "../../config/configuration.js";
import {
  canonicalContentType,
  contentTypeProblem,
} from "../applications/content-type.js";
import {
  extraHeadersProblem,
  normalizeExtraHeaders,
  parseExtraHeaders,
} from "./extra-headers.js";
import { parseAnswer, type AnswerSpec, type RecordSpec } from "./answer.js";
import { assertSafeUrl, urlShapeProblem } from "./safe-url.js";
import { CallbacksService } from "../callbacks/callbacks.service.js";
import type { CallbackParams } from "../callbacks/callback-types.js";
import type { CallMedia } from "./call-media.js";

export interface ResolveContext {
  callUuid: string;
  fromNumber: string;
  toNumber: string;
  direction: CallDirection;
  callStatus: CallStatus;
  extraHeaders?: string | null;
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
  /** `<Record>` from the Answer XML, started once the app leg answers. */
  record?: RecordSpec | null;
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

const RESERVED_ANSWER_PARAMS = new Set([
  "From",
  "To",
  "RequestUUID",
  "CallUUID",
  "Direction",
  "Event",
  "CallStatus",
  "ALegUUID",
  "ALegRequestUUID",
]);

/**
 * Append each `extraHeaders` pair as its own query parameter, the way Plivo
 * exposes custom information to an Answer URL. Keys that would shadow the
 * platform callbacks are dropped.
 */
export function appendExtraHeaders(
  url: string,
  extraHeaders: string | null | undefined,
): string {
  let out = url;
  for (const { key, value } of parseExtraHeaders(extraHeaders)) {
    if (!key || RESERVED_ANSWER_PARAMS.has(key)) continue;
    out = withQuery(out, key, value);
  }
  return out;
}

/**
 * Answer URL resolution. One request per application leg; the
 * response's `<Stream>` decides the media URL and its attributes. When the
 * primary Answer URL is unreachable or returns invalid XML, the application's
 * `fallbackAnswerUrl` is tried.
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
    media: CallMedia,
    ctx: ResolveContext,
  ): Promise<ResolvedTarget> {
    const answerUrl = media.answerUrl;
    await this.assertUrl(answerUrl, "answer", "answerUrl");
    const extraHeaders = normalizeExtraHeaders(
      ctx.extraHeaders ?? media.extraHeaders,
    );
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
      // Sent for API-initiated outbound calls; here RequestUUID and
      // CallUUID are the same platform uuid.
      ALegRequestUUID: ctx.callUuid,
    };
    // The per-call `extraHeaders` travel as individual answer_url query
    // parameters; the query string is preserved, but custom form fields are
    // not forwarded.
    const answerUrlWithQuery = appendExtraHeaders(answerUrl, extraHeaders);

    let spec: AnswerSpec;
    try {
      spec = await this.fetchAnswer(
        media,
        media.answerMethod,
        answerUrlWithQuery,
        params,
      );
    } catch (primaryError) {
      if (!media.fallbackAnswerUrl) throw primaryError;
      await this.assertUrl(
        media.fallbackAnswerUrl,
        "answer",
        "fallbackAnswerUrl",
      );
      const fallbackUrl = appendExtraHeaders(
        media.fallbackAnswerUrl,
        extraHeaders,
      );
      try {
        spec = await this.fetchAnswer(
          media,
          media.fallbackMethod,
          fallbackUrl,
          params,
        );
      } catch (fallbackError) {
        throw new AnswerUrlError(
          `Answer URL and fallback failed: ${(primaryError as Error).message}; ${(fallbackError as Error).message}`,
        );
      }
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
    const record = spec.record ?? null;
    if (record) {
      if (record.recordChannelType && record.recordChannelType !== "mono")
        throw new AnswerUrlError("Record recordChannelType must be mono");
      if (
        record.maxLength !== undefined &&
        (record.maxLength < 1 || record.maxLength > 14_400)
      )
        throw new AnswerUrlError(
          "Record maxLength must be between 1 and 14400 seconds",
        );
      for (const [field, value] of [
        ["action", record.action],
        ["callbackUrl", record.callbackUrl],
      ] as const) {
        if (!value) continue;
        const problem = urlShapeProblem(value, "answer", {
          allowInsecure: this.allowInsecure,
        });
        if (problem) throw new AnswerUrlError(`Record ${field}: ${problem}`);
      }
    }
    const resolved: ResolvedTarget = {
      codec,
      uri: spec.uri,
      extraHeaders:
        responseHeaders ??
        normalizeExtraHeaders(ctx.extraHeaders ?? media.extraHeaders),
      contentType: canonicalContentType(spec.contentType),
      bidirectional: spec.bidirectional ?? false,
      keepCallAlive: spec.keepCallAlive ?? false,
      statusCallbackUrl: spec.statusCallbackUrl ?? null,
      statusCallbackMethod: spec.statusCallbackMethod ?? "POST",
      statusCallbackSecret: spec.statusCallbackUrl
        ? media.callbackSecret
        : null,
      record,
    };
    this.log.debug(`resolved ${media.name} for ${ctx.callUuid}: ${codec}`);
    return resolved;
  }

  /** Request one Answer URL and parse its `<Stream>` response. */
  private async fetchAnswer(
    media: CallMedia,
    method: "POST" | "GET",
    url: string,
    params: CallbackParams,
  ): Promise<AnswerSpec> {
    let res: Response;
    try {
      res = await this.callbacks.answer(
        media.callbackSecret,
        method,
        url,
        params,
        {},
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

    try {
      return parseAnswer(text);
    } catch (e) {
      throw new AnswerUrlError(
        `Answer response is invalid: ${(e as Error).message}`,
      );
    }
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
