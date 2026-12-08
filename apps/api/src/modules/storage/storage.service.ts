/** Injection token for the object store backing recordings. */
export const OBJECT_STORAGE = Symbol("OBJECT_STORAGE");

/**
 * Object storage for recording files. S3 is the only driver: there is no local
 * filesystem fallback. `S3_BUCKET` is required, so the API refuses to boot
 * without recording storage; `configured` remains as a defensive check.
 */
export interface ObjectStorage {
  readonly configured: boolean;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** A short-lived download URL for `key`. */
  downloadUrl(key: string, expiresInSeconds: number): Promise<string>;
}
