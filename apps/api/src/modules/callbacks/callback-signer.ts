import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Application } from "@gsm2sip-telephony/database";
import { signV3 } from "@gsm2sip-telephony/callback-signature";
import { AppConfig } from "../../config/configuration.js";
import { decryptSecret, deriveKey } from "../../common/utils/secret-box.js";
import type { CallbackMethod, CallbackParams } from "./callback-types.js";

export interface SignedCallback {
  url: string;
  headers: Record<string, string>;
}

/** Per-application callback secrets and V3 request signing. */
@Injectable()
export class CallbackSigner {
  private readonly log = new Logger(CallbackSigner.name);
  private readonly key: Buffer;

  constructor(config: ConfigService<AppConfig, true>) {
    this.key = deriveKey(
      config.getOrThrow("security.credentialKey", { infer: true }),
    );
  }

  /** Decrypted per-application callback secret. */
  applicationSecret(app: Application | null): string | null {
    if (!app?.callbackSecret) return null;
    try {
      return decryptSecret(app.callbackSecret, this.key);
    } catch (e) {
      this.log.warn(`callback signature skipped: ${(e as Error).message}`);
      return null;
    }
  }

  sign(
    app: Application | null,
    method: CallbackMethod,
    url: string,
    params: CallbackParams,
  ): SignedCallback {
    const secret = this.applicationSecret(app);
    if (secret) {
      const signed = signV3({ method, url, params, secret });
      return { url: signed.url, headers: { ...signed.headers } };
    }
    // No secret: POST carries the fields in the body, but GET has no body, so
    // the parameters still have to be appended to the URL.
    if (method !== "GET") return { url, headers: {} };
    return { url: this.unsignedGetUrl(url, params), headers: {} };
  }

  /** Same encoding and separator rules as `signV3`'s GET path. */
  private unsignedGetUrl(url: string, params: CallbackParams): string {
    const query = Object.entries(params)
      .filter(([, value]) => value !== null && value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(
        ([name, value]) =>
          `${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`,
      )
      .join("&");
    if (!query) return url;
    const separator =
      url.endsWith("?") || url.endsWith("&")
        ? ""
        : url.includes("?")
          ? "&"
          : "?";
    return `${url}${separator}${query}`;
  }
}
