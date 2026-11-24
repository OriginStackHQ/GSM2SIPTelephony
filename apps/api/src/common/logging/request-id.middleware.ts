import { Injectable, Logger, type NestMiddleware } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { runWithRequestContext } from "./request-context.js";

/** Incoming IDs are trusted only when they are short and log-safe. */
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function requestIdFrom(value: string | undefined): string {
  return value && REQUEST_ID.test(value) ? value : randomUUID();
}

/**
 * Assigns `X-Request-Id` to every request (echoing a valid inbound one),
 * exposes it to the logger through AsyncLocalStorage, and writes one access
 * log line when the response finishes.
 */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  private readonly log = new Logger("HTTP");

  use(req: Request, res: Response, next: NextFunction): void {
    const requestId = requestIdFrom(req.header("x-request-id"));
    res.setHeader("X-Request-Id", requestId);

    const started = process.hrtime.bigint();
    runWithRequestContext({ requestId }, () => {
      res.on("finish", () => {
        // Docker probes /health every few seconds; logging them is noise.
        if (req.path === "/health" || req.path.startsWith("/docs")) return;
        const match = /^\/v1\/(calls|messages)\/([0-9a-fA-F-]{36})$/.exec(
          req.path,
        );
        const callId = match?.[1] === "calls" ? match[2] : undefined;
        const messageId = match?.[1] === "messages" ? match[2] : undefined;
        const durationMs =
          Number(process.hrtime.bigint() - started) / 1_000_000;
        this.log.log(`${req.method} ${req.originalUrl} ${res.statusCode}`, {
          requestId,
          callId,
          messageId,
          status: res.statusCode,
          durationMs: Math.round(durationMs * 10) / 10,
        });
      });
      next();
    });
  }
}
