import { ConflictException } from "@nestjs/common";

/**
 * Drizzle 0.45 wraps every driver error in `DrizzleQueryError`, which keeps the
 * original pg error on `cause`; the Postgres SQLSTATE (`code`) lives there, not
 * on the thrown error. Walk the cause chain instead of only checking the top
 * level.
 */
export function isUniqueViolation(e: unknown): boolean {
  let current: unknown = e;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object") return false;
    if ((current as { code?: unknown }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Map a unique-constraint violation to HTTP 409; rethrow anything else. */
export function rethrowUniqueViolation(e: unknown, message: string): never {
  if (isUniqueViolation(e)) throw new ConflictException(message);
  throw e;
}
