import { createHash, randomBytes, timingSafeEqual } from "crypto";

/** Crockford base32: no I, L, O or U (avoids visual ambiguity). */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** `AC` + 30 Crockford base32 characters (32 chars total, URL-safe). */
export function generateAuthId(): string {
  const bytes = randomBytes(19); // 152 bits; only the low 150 are used
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let out = "";
  for (let i = 29; i >= 0; i--)
    out += CROCKFORD[Number((bits >> BigInt(i * 5)) & 31n)];
  return `AC${out}`;
}

/** 32 random bytes, 43 URL-safe characters. */
export function generateAuthToken(): string {
  return randomBytes(32).toString("base64url");
}

/** 32 random bytes, used to sign this account's callbacks. */
export function generateCallbackSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Lowercase hex SHA-256; a fast hash is enough for a 256-bit random token. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Constant-time comparison of a token against a stored hash. */
export function verifyTokenHash(token: string, expectedHash: string): boolean {
  const given = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Compared with when `auth_id` does not exist, to keep the failure timing flat. */
export const DUMMY_TOKEN_HASH = hashToken("invalid-account-credential");
