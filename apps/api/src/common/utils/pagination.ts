import { BadRequestException } from "@nestjs/common";
import { isUuid } from "./uuid.js";

/** Clamp a caller-supplied page size into a safe range. */
export const clampLimit = (limit: number, max = 200) =>
  Math.max(1, Math.min(limit, max));

/** Opaque keyset cursor: the last row's timestamp and uuid. */
export interface PageCursor {
  at: string;
  id: string;
}

export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(JSON.stringify({ at: at.toISOString(), id })).toString(
    "base64url",
  );
}

export function decodeCursor(raw: string): PageCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new BadRequestException("invalid cursor");
  }
  if (!parsed || typeof parsed !== "object")
    throw new BadRequestException("invalid cursor");
  const { at, id } = parsed as { at?: unknown; id?: unknown };
  if (
    typeof at !== "string" ||
    Number.isNaN(Date.parse(at)) ||
    typeof id !== "string" ||
    !isUuid(id)
  )
    throw new BadRequestException("invalid cursor");
  return { at, id };
}
