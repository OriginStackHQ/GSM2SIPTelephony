import {
  ConsoleLogger,
  type ConsoleLoggerOptions,
  type LogLevel,
} from "@nestjs/common";
import { currentRequestId } from "./request-context.js";

/**
 * Nest's ConsoleLogger with the request ID attached to every record.
 *
 * JSON mode (the default) adds a top-level `requestId` field; pretty mode
 * prefixes the line. `structuredParams`/`flattenParams` let callers pass
 * `{ callId }` / `{ messageId }` and have them appear as JSON fields.
 */
export class AppLogger extends ConsoleLogger {
  constructor(options: Pick<ConsoleLoggerOptions, "json">) {
    super({
      json: options.json,
      structuredParams: true,
      flattenParams: true,
    });
  }

  protected override getJsonLogObject(
    message: unknown,
    options: {
      context: string;
      logLevel: LogLevel;
      writeStreamType?: "stdout" | "stderr";
      errorStack?: unknown;
      params?: Record<string, any>;
      error?: Error;
    },
  ): {
    [key: string]: unknown;
    level: LogLevel;
    pid: number;
    timestamp: number;
    message: unknown;
    context?: string;
    stack?: unknown;
    error?: Record<string, unknown>;
    params?: Record<string, any>;
  } {
    const record = super.getJsonLogObject(message, options);
    const requestId = currentRequestId();
    return requestId ? { ...record, requestId } : record;
  }

  protected override formatMessage(
    logLevel: LogLevel,
    message: unknown,
    pidMessage: string,
    formattedLogLevel: string,
    contextMessage: string,
    timestampDiff: string,
    params?: Record<string, any>,
  ): string {
    const line = super.formatMessage(
      logLevel,
      message,
      pidMessage,
      formattedLogLevel,
      contextMessage,
      timestampDiff,
      params,
    );
    const requestId = currentRequestId();
    return requestId ? `[req=${requestId}] ${line}` : line;
  }
}
