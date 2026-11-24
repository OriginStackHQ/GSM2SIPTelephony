import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "crypto";

/** 32-byte key from `WS_CREDENTIAL_KEY` (base64/base64url) or a SHA-256 of any string. */
export function deriveKey(raw: string): Buffer {
  if (!raw) throw new Error("WS_CREDENTIAL_KEY is required for secrets");
  const decoded = /^[A-Za-z0-9+/]{43}=?$/.test(raw)
    ? Buffer.from(raw, "base64")
    : /^[A-Za-z0-9_-]{43}$/.test(raw)
      ? Buffer.from(raw, "base64url")
      : null;
  if (decoded?.length === 32) return decoded;
  return createHash("sha256").update(raw).digest();
}

/** `v1:<iv>:<tag>:<ciphertext>` with base64url fields (AES-256-GCM). */
export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

export function decryptSecret(value: string, key: Buffer): string {
  const [version, iv, tag, ciphertext] = value.split(":");
  if (version !== "v1" || !iv || !tag || !ciphertext)
    throw new Error("unsupported secret format");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(iv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}


