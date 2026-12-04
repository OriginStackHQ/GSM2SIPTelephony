import { Injectable } from "@nestjs/common";
import { signV3 } from "@gsm2sip-telephony/callback-signature";
import type { CallbackMethod, CallbackParams } from "./callback-types.js";

export interface SignedCallback {
  url: string;
  headers: Record<string, string>;
}

/** V3 request signing with the account's callback secret. */
@Injectable()
export class CallbackSigner {
  sign(
    secret: string | null,
    method: CallbackMethod,
    url: string,
    params: CallbackParams,
  ): SignedCallback {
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
