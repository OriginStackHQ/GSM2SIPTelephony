# Callback signatures (V3)

Every callback carries two headers:

```
X-GSM2SIP-Signature-V3: <base64 HMAC-SHA256>
X-GSM2SIP-Signature-V3-Nonce: <nonce>
```

The HMAC key is your account's `callbackSecret` (returned once at signup; rotate with `POST /v1/accounts/me/callback-secret`). The reference implementation is the `@gsm2sip-telephony/callback-signature` package (`signV3` / `v3Payload`).

## The signing string

Build `payload`, then `signature = base64(HMAC-SHA256(secret, payload))`.

Base URL = scheme + authority + **percent-decoded** path (query excluded). Keep the scheme, host and explicit port exactly as configured.

**POST** (fields are in the form body):

```
payload = base[?query] + <sorted namevalue pairs of form fields> + "." + nonce
```

- The URL's own query string, if any, is sorted by name and only the first value per name is kept, with no re-encoding.
- Form fields are sorted by name (then value), rendered as `name + value` with no separator, and concatenated.
- When both a URL query and form fields exist, a `.` separates the URL part from the fields.

**GET** (fields are in the query string):

```
payload = base[?sorted query of URL params + GET params] + "." + nonce
```

Param names not already in the URL are added; everything is sorted by name, first value only, no re-encoding.

Sorting is byte-wise and case-sensitive.

## Examples

POST `https://example.com/abcd?foo=bar` with form fields `Digits=1234, To=+15555555555, From=+15551111111, CallUUID=4vbcpem8-…`, nonce `n`:

```
https://example.com/abcd?foo=bar.CallUUID4vbcpem8-…Digits1234From+15551111111To+15555555555.n
```

POST with no URL query:

```
https://example.com/abcdCallUUID4vbcpem8-…Digits1234From+15551111111To+15555555555.n
```

## Verifying (Node.js)

```ts
import { v3Payload } from "@gsm2sip-telephony/callback-signature";
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(
  secret: string,
  method: "POST" | "GET",
  url: string,
  params: Record<string, string>,
  nonce: string,
  received: string,
) {
  const payload = v3Payload({ method, url, params, secret, nonce });
  const expected = createHmac("sha256", secret)
    .update(payload)
    .digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Compare in constant time. For GET you may pass the full received URL as `url` with no `params`.
