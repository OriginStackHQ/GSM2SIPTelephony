import { ServiceUnavailableException } from "@nestjs/common";
import { requestIdFrom } from "../src/common/logging/request-id.middleware.js";
import { resolveEndStatus } from "../src/modules/calls/call-status.js";
import { CallLifecycleService } from "../src/modules/calls/call-lifecycle.service.js";
import {
  CallSessions,
  type CallSession,
} from "../src/modules/calls/call-sessions.js";
import { CallsService } from "../src/modules/calls/calls.service.js";
import {
  buildAppDial,
  buildGsmDial,
  encodeDialValue,
  normalizeEndpoint,
} from "../src/modules/calls/dial-string.js";
import { isE164 } from "../src/common/utils/e164.js";
import { decodeCursor, encodeCursor } from "../src/common/utils/pagination.js";
import {
  createApplicationSchema,
  updateApplicationSchema,
} from "../src/modules/applications/dto/applications.dto.js";
import { CallbackSigner } from "../src/modules/callbacks/callback-signer.js";
import { CallbacksService } from "../src/modules/callbacks/callbacks.service.js";
import { messageCallback } from "../src/modules/messages/message-callback.js";
import { parseAnswer } from "../src/modules/calls/answer.js";
import {
  extraHeadersProblem,
  normalizeExtraHeaders,
} from "../src/modules/calls/extra-headers.js";
import { updateGatewaySchema } from "../src/modules/gateways/dto/gateways.dto.js";
import { createCallSchema } from "../src/modules/calls/dto/calls.dto.js";
import { isPrivateAddress } from "../src/modules/calls/safe-url.js";
import {
  headerMap,
  parseEncoding,
  parseSmsTime,
  reportStatus,
  statusesBelow,
} from "../src/modules/messages/sms-headers.js";
import { measureSms } from "../src/modules/messages/sms-measure.js";
import { sendMessageSchema } from "../src/modules/messages/dto/messages.dto.js";
import { updateNumberSchema } from "../src/modules/numbers/dto/numbers.dto.js";
import { RootController } from "../src/root.controller.js";
import { signV3, v3Payload } from "@gsm2sip-telephony/callback-signature";
import { ConfigService } from "@nestjs/config";
import type { HttpClient } from "@nestjs/http-client";
import {
  NonRetryableMessageError,
  type Outbox,
  type OutboxDeadLetters,
  type OutboxHandlerContext,
  type OutboxInbox,
} from "@nestjs/outbox";
import type { Transaction } from "@gsm2sip-telephony/database";
import { createHmac } from "crypto";
import type { AppConfig } from "../src/config/configuration.js";
import {
  WebhooksService,
  type WebhookPayload,
} from "../src/modules/webhooks/webhooks.service.js";
import { OutboxRetentionService } from "../src/modules/retention/outbox-retention.service.js";

describe("E.164", () => {
  it.each(["+919876543210", "+14155550100"])("accepts %s", (n) =>
    expect(isE164(n)).toBe(true),
  );
  it.each([
    "919876543210",
    "+0123456789",
    "+12",
    "+1234567890123456",
    "09876543210",
    "",
    null,
    5,
  ])("rejects %p", (n) => expect(isE164(n)).toBe(false));
});

describe("dial strings", () => {
  const ctx = {
    callUuid: "u-1",
    toNumber: "+911111111111",
    fromNumber: "+922222222222",
    direction: "outbound" as const,
    gatewayEndpoint: "1001",
    grantId: "grant-1",
    codec: "ulaw" as const,
  };
  const app = {
    targetType: "websocket" as const,
    answerUrl: "https://app.example.com/answer",
  };

  it("websocket target dials the stable edge section with the grant", () => {
    expect(buildAppDial(app, ctx)).toBe(
      "WebSocket/edge/c(ulaw)v(grant=grant-1,callId=u-1,toNumber=%2B911111111111,fromNumber=%2B922222222222,gateway=PJSIP%2F1001,direction=outbound)f(json)",
    );
  });
  it("forwards wire-style extraHeaders", () => {
    expect(
      buildAppDial(app, {
        ...ctx,
        extraHeaders: "customerId=12345,language=es",
      }),
    ).toBe(
      "WebSocket/edge/c(ulaw)v(grant=grant-1,callId=u-1,toNumber=%2B911111111111,fromNumber=%2B922222222222,gateway=PJSIP%2F1001,direction=outbound,extraHeaders=customerId%3D12345%2Clanguage%3Des)f(json)",
    );
  });
  it("websocket requires a grant", () => {
    expect(() => buildAppDial(app, { ...ctx, grantId: undefined })).toThrow(
      /grant/,
    );
  });
  it("sip target is used verbatim", () => {
    expect(
      buildAppDial({ targetType: "sip", answerUrl: "PJSIP/2000" }, ctx),
    ).toBe("PJSIP/2000");
  });
  it("escapes the characters ast_uri_verify_encoded rejects", () => {
    expect(encodeDialValue("a!b'c(d)e*f~g+h")).toBe(
      "a%21b%27c%28d%29e%2Af%7Eg%2Bh",
    );
  });
  it("gsm leg puts the +E.164 in the R-URI user", () => {
    expect(buildGsmDial("+911111111111", "1001")).toBe(
      "PJSIP/+911111111111@1001",
    );
  });
  it("normalises endpoint names", () => {
    expect(normalizeEndpoint("1001")).toBe("1001");
    expect(normalizeEndpoint("PJSIP/1001")).toBe("1001");
    expect(normalizeEndpoint("PJSIP/1001-0000001a")).toBe("1001");
  });
});

describe("answerUrl and answer parsing", () => {
  it("websocket accepts an https Answer URL and rejects a section name", () => {
    expect(
      createApplicationSchema.safeParse({
        name: "voice-app",
        targetType: "websocket",
        answerUrl: "https://app.example.com/answer",
        callbackSecret: "ws-callback-secret-0123456789abcdef",
      }).success,
    ).toBe(true);
    expect(
      createApplicationSchema.safeParse({
        name: "voice-app",
        targetType: "websocket",
        answerUrl: "pipecat",
        callbackSecret: "ws-callback-secret-0123456789abcdef",
      }).success,
    ).toBe(false);
  });

  it("rejects userinfo, fragments and non-https URLs", () => {
    for (const answerUrl of [
      "https://u:p@app.example.com/a",
      "https://app.example.com/a#x",
      "http://app.example.com/a",
      "PJSIP/2000",
    ])
      expect(
        createApplicationSchema.safeParse({
          name: "voice-app",
          targetType: "websocket",
          answerUrl,
        }).success,
      ).toBe(false);
  });

  it("rejects L16", () => {
    expect(
      createApplicationSchema.safeParse({
        name: "voice-app",
        targetType: "websocket",
        answerUrl: "https://app.example.com/answer",
        contentType: "audio/x-l16;rate=16000",
      }).success,
    ).toBe(false);
  });

  it("parses the XML Stream and its attributes", () => {
    expect(
      parseAnswer(
        `<?xml version="1.0"?><Response><Stream bidirectional="true" keepCallAlive="false" contentType="audio/x-mulaw;rate=8000" extraHeaders="tenant=acme;lang=en">wss://app.example.com/ws?a=1&amp;b=2</Stream></Response>`,
      ),
    ).toEqual({
      uri: "wss://app.example.com/ws?a=1&b=2",
      extraHeaders: "tenant=acme;lang=en",
      contentType: "audio/x-mulaw;rate=8000",
      bidirectional: true,
      keepCallAlive: false,
      statusCallbackUrl: undefined,
      statusCallbackMethod: undefined,
    });
  });

  it("refuses DTDs and missing Stream elements", () => {
    expect(() =>
      parseAnswer(
        '<!DOCTYPE x [<!ENTITY e "x">]><Response><Stream>wss://x</Stream></Response>',
      ),
    ).toThrow(/DTD/);
    expect(() => parseAnswer("<Response></Response>")).toThrow(/Stream/);
  });

  it("refuses multiple Stream elements", () => {
    expect(() =>
      parseAnswer(
        "<Response><Stream>wss://a</Stream><Stream>wss://b</Stream></Response>",
      ),
    ).toThrow(/more than one/);
  });

  it("requires a Response root", () => {
    expect(() => parseAnswer("<Stream>wss://x</Stream>")).toThrow(/Response/);
  });

  it("accepts case-insensitive attributes and other instructions", () => {
    expect(
      parseAnswer(
        '<Response><Stream extraheaders="a=1;b=2">wss://x</Stream></Response>',
      ),
    ).toMatchObject({ uri: "wss://x", extraHeaders: "a=1;b=2" });
    expect(
      parseAnswer(
        "<Response><Speak>hi</Speak><Stream>wss://x</Stream></Response>",
      ),
    ).toMatchObject({ uri: "wss://x" });
  });

  it("parses the JSON answer variant", () => {
    expect(
      parseAnswer(
        JSON.stringify({
          uri: "wss://x",
          bidirectional: true,
        }),
      ),
    ).toMatchObject({ uri: "wss://x", bidirectional: true });
  });
});

describe("extra headers", () => {
  it("normalises wire semicolons to the internal comma form", () => {
    expect(normalizeExtraHeaders("a=1;b=2")).toBe("a=1,b=2");
    expect(normalizeExtraHeaders("a=1,b=2")).toBe("a=1,b=2");
  });
  it("rejects bad keys and separators in values", () => {
    expect(extraHeadersProblem("bad key=1")).toMatch(/key/);
    expect(extraHeadersProblem("a=b;c")).toBeNull();
    expect(extraHeadersProblem("a==b")).toMatch(/value/);
  });
});

describe("per-call extraHeaders", () => {
  const base = {
    fromNumber: "+919876543210",
    toNumber: "+14155550100",
    applicationId: "00000000-0000-4000-8000-000000000000",
  };

  it("accepts a valid key=value list", () => {
    expect(
      createCallSchema.safeParse({
        ...base,
        extraHeaders: "tenant=acme,lang=en",
      }).success,
    ).toBe(true);
  });

  it("rejects bad keys and control characters", () => {
    expect(
      createCallSchema.safeParse({ ...base, extraHeaders: "bad key=1" })
        .success,
    ).toBe(false);
    expect(
      createCallSchema.safeParse({ ...base, extraHeaders: "a=1\nb=2" }).success,
    ).toBe(false);
  });
});

describe("cursor pagination", () => {
  it("round-trips a cursor", () => {
    const at = new Date("2026-01-01T00:00:00.000Z");
    const id = "00000000-0000-4000-8000-000000000000";
    expect(decodeCursor(encodeCursor(at, id))).toEqual({
      at: at.toISOString(),
      id,
    });
  });

  it("rejects an invalid cursor", () => {
    expect(() => decodeCursor("not-a-cursor")).toThrow();
    expect(() =>
      decodeCursor(Buffer.from("{}").toString("base64url")),
    ).toThrow();
  });
});

describe("SSRF private-address detection", () => {
  it("flags IPv4-mapped IPv6 in dotted and hex forms", () => {
    for (const ip of [
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "64:ff9b::7f00:1",
      "2002:7f00:1::",
    ])
      expect(isPrivateAddress(ip)).toBe(true);
  });

  it("allows public IPv6 addresses", () => {
    expect(isPrivateAddress("2001:4860:4860::8888")).toBe(false);
  });
});

describe("resolveEndStatus", () => {
  const o = { direction: "outbound" as const, answered: false };
  const i = { direction: "inbound" as const, answered: false };
  it("answered is always completed", () =>
    expect(
      resolveEndStatus({ ...o, answered: true, cause: 16, source: "gsm" }),
    ).toBe("completed"));
  it("outbound busy/no-answer/failed", () => {
    expect(resolveEndStatus({ ...o, cause: 17, source: "gsm" })).toBe("busy");
    expect(resolveEndStatus({ ...o, cause: 19, source: "gsm" })).toBe(
      "no-answer",
    );
    expect(resolveEndStatus({ ...o, cause: 34, source: "gsm" })).toBe("failed");
    expect(resolveEndStatus({ ...o, cause: 19, source: "timeout" })).toBe(
      "no-answer",
    );
  });
  it("inbound: caller hangs up early = cancelled, app leg dies = failed, unrouted = failed", () => {
    expect(resolveEndStatus({ ...i, cause: 16, source: "gsm" })).toBe(
      "cancelled",
    );
    expect(resolveEndStatus({ ...i, cause: 38, source: "app" })).toBe("failed");
    expect(resolveEndStatus({ ...i, cause: 21, source: "unrouted" })).toBe(
      "failed",
    );
  });
  it("api hangup before answer = cancelled", () =>
    expect(resolveEndStatus({ ...o, cause: 16, source: "api" })).toBe(
      "cancelled",
    ));
});

describe("SMS headers & reports", () => {
  it("lower-cases header names", () =>
    expect(
      headerMap([
        { key: "X-SMS-From", value: "+1" },
        { key: "X-Sms-Id", value: "a" },
      ]),
    ).toEqual({ "x-sms-from": "+1", "x-sms-id": "a" }));
  it("accepts the object form Asterisk 22 sends", () =>
    expect(
      headerMap({ "X-GW-Event": "registered", "X-GW-Number-0": "+15550001" }),
    ).toEqual({ "x-gw-event": "registered", "x-gw-number-0": "+15550001" }));
  it("maps the gateway report events", () => {
    expect(reportStatus("submitted")).toBe("submitted");
    expect(reportStatus("DELIVERED")).toBe("delivered");
    expect(reportStatus("undelivered")).toBe("undelivered");
    expect(reportStatus("failed")).toBe("failed");
    expect(reportStatus("bogus")).toBeNull();
  });
  it("parses the gateway's ISO-8601 SMS timestamps", () => {
    expect(parseSmsTime("2026-11-24T15:55:06Z")?.toISOString()).toBe(
      "2026-11-24T15:55:06.000Z",
    );
    expect(parseSmsTime("not-a-date")).toBeUndefined();
    expect(parseSmsTime(undefined)).toBeUndefined();
  });
  it("normalises the gateway's SMS encoding", () => {
    expect(parseEncoding("gsm7")).toBe("GSM7");
    expect(parseEncoding("UCS2")).toBe("UCS2");
    expect(parseEncoding("8bit")).toBe("8BIT");
    expect(parseEncoding("bogus")).toBeUndefined();
    expect(parseEncoding(undefined)).toBeUndefined();
  });
  it("measures GSM-7 and UCS-2 messages like the gateway", () => {
    expect(measureSms("hello")).toEqual({ parts: 1, encoding: "GSM7" });
    expect(measureSms("a".repeat(160))).toEqual({ parts: 1, encoding: "GSM7" });
    expect(measureSms("a".repeat(161))).toEqual({ parts: 2, encoding: "GSM7" });
    expect(measureSms("a".repeat(306))).toEqual({ parts: 2, encoding: "GSM7" });
    expect(measureSms("a".repeat(307))).toEqual({ parts: 3, encoding: "GSM7" });
    // € is a GSM-7 extension character: two septets.
    expect(measureSms("€".repeat(80))).toEqual({ parts: 1, encoding: "GSM7" });
    expect(measureSms("€".repeat(81))).toEqual({ parts: 2, encoding: "GSM7" });
    // Devanagari forces UCS-2: 70 code units per part, 67 per concatenated part.
    expect(measureSms("न".repeat(70))).toEqual({ parts: 1, encoding: "UCS2" });
    expect(measureSms("न".repeat(71))).toEqual({ parts: 2, encoding: "UCS2" });
    // An emoji is a surrogate pair: two UTF-16 code units.
    expect(measureSms("😀".repeat(35))).toEqual({ parts: 1, encoding: "UCS2" });
    expect(measureSms("😀".repeat(36))).toEqual({ parts: 2, encoding: "UCS2" });
  });
});

describe("update DTOs can clear optional fields with null", () => {
  const ok = (
    schema: { safeParse: (v: unknown) => { success: boolean } },
    plain: object,
  ) => schema.safeParse(plain).success;

  it("gateway update no longer accepts the removed host field", () => {
    expect(ok(updateGatewaySchema, { sipPassword: "Gate1001PassWord" })).toBe(
      true,
    );
    expect(ok(updateGatewaySchema, { host: "10.0.0.1" })).toBe(false);
  });

  it("application webhookUrl and extraHeaders accept null", () => {
    expect(
      ok(updateApplicationSchema, {
        webhookUrl: null,
        extraHeaders: null,
      }),
    ).toBe(true);
  });

  it("application messageUrl and messageMethod accept values or null", () => {
    expect(
      ok(createApplicationSchema, {
        name: "sms",
        targetType: "sip",
        answerUrl: "PJSIP/2000",
        callbackSecret: "sip-callback-secret-0123456789abcdef",
        messageUrl: "https://example.com/sms",
        messageMethod: "GET",
      }),
    ).toBe(true);
    expect(
      ok(updateApplicationSchema, { messageUrl: null, messageMethod: null }),
    ).toBe(true);
  });

  it("requires callbackSecret for every application", () => {
    expect(
      ok(createApplicationSchema, {
        name: "sip",
        targetType: "sip",
        answerUrl: "PJSIP/2000",
      }),
    ).toBe(false);
    expect(
      ok(createApplicationSchema, {
        name: "ws",
        targetType: "websocket",
        answerUrl: "https://example.com/answer",
      }),
    ).toBe(false);
    expect(
      ok(createApplicationSchema, {
        name: "ws",
        targetType: "websocket",
        answerUrl: "https://example.com/answer",
        callbackSecret: "ws-callback-secret-0123456789abcdef",
      }),
    ).toBe(true);
    expect(ok(updateApplicationSchema, { callbackSecret: null })).toBe(false);
  });

  it("outbound SMS requires applicationId", () => {
    const base = {
      fromNumber: "+14155550100",
      toNumber: "+919876543210",
      text: "hi",
    };
    expect(ok(sendMessageSchema, base)).toBe(false);
    expect(
      ok(sendMessageSchema, {
        ...base,
        applicationId: "00000000-0000-4000-8000-000000000000",
      }),
    ).toBe(true);
  });

  it("number applicationId accepts null (unbind)", () => {
    expect(ok(updateNumberSchema, { applicationId: null })).toBe(true);
  });
});

describe("SMS callback params", () => {
  const base = {
    messageUuid: "m-1",
    fromNumber: "+15551111111",
    toNumber: "+15552222222",
  };

  it("inbound carries Plivo names plus Text", () => {
    expect(
      messageCallback(
        { ...base, direction: "inbound", status: "received", body: "hi" },
        "message.received",
      ),
    ).toEqual({
      From: "+15551111111",
      To: "+15552222222",
      MessageUUID: "m-1",
      Type: "sms",
      Direction: "inbound",
      Event: "message.received",
      Status: "received",
      Text: "hi",
    });
  });

  it("outbound status uses the Plivo Status and Units", () => {
    expect(
      messageCallback(
        { ...base, direction: "outbound", status: "queued", parts: 2 },
        "message.sent",
      ),
    ).toMatchObject({ Status: "sent", Units: 2 });
    expect(
      messageCallback(
        {
          ...base,
          direction: "outbound",
          status: "failed",
          error: "no report from gateway",
        },
        "message.failed",
      ),
    ).toMatchObject({
      Status: "failed",
      Units: 1,
      ErrorReason: "no report from gateway",
    });
  });
});

describe("V3 callback signature", () => {
  const url = "https://example.com/abcd?foo=bar";
  const params = {
    Digits: "1234",
    To: "+15555555555",
    From: "+15551111111",
    CallUUID: "4vbcpem8-0u46-x1ha-9af1-438vc92bf374",
  };

  it("appends sorted name/value pairs to a POST URL", () => {
    expect(
      v3Payload({ method: "POST", url, params, secret: "x", nonce: "n" }),
    ).toBe(
      "https://example.com/abcd?foo=bar.CallUUID4vbcpem8-0u46-x1ha-9af1-438vc92bf374Digits1234From+15551111111To+15555555555.n",
    );
  });

  it("signs POST form fields directly when the URL has no query", () => {
    expect(
      v3Payload({
        method: "POST",
        url: "https://example.com/abcd",
        params,
        secret: "x",
        nonce: "n",
      }),
    ).toBe(
      "https://example.com/abcdCallUUID4vbcpem8-0u46-x1ha-9af1-438vc92bf374Digits1234From+15551111111To+15555555555.n",
    );
  });

  it("folds GET params into the query and signs that URL", () => {
    const signed = signV3({
      method: "GET",
      url,
      params,
      secret: "x",
      nonce: "n",
    });
    expect(signed.url).toBe(
      "https://example.com/abcd?foo=bar&CallUUID=4vbcpem8-0u46-x1ha-9af1-438vc92bf374&Digits=1234&From=%2B15551111111&To=%2B15555555555",
    );
    expect(
      v3Payload({ method: "GET", url, params, secret: "x", nonce: "n" }),
    ).toBe(
      "https://example.com/abcd?CallUUID=4vbcpem8-0u46-x1ha-9af1-438vc92bf374&Digits=1234&From=+15551111111&To=+15555555555&foo=bar.n",
    );
  });

  it("emits GSM2SIP headers with a nonce by default", () => {
    const signed = signV3({ method: "POST", url, params, secret: "x" });
    expect(signed.headers["X-GSM2SIP-Signature-V3"]).toMatch(
      /^[A-Za-z0-9+/=]+$/,
    );
    expect(signed.headers["X-GSM2SIP-Signature-V3-Nonce"]).toBeTruthy();
  });
});

describe("callback URL and secret validation", () => {
  const base = {
    name: "voice-app",
    targetType: "websocket" as const,
    answerUrl: "https://app.example.com/answer",
  };

  it("rejects a malformed callback URL instead of crashing signV3", () => {
    for (const messageUrl of ["https://[", "https://", "https://exa mple.com"])
      expect(
        createApplicationSchema.safeParse({ ...base, messageUrl }).success,
      ).toBe(false);
  });

  it("caps callbackSecret at 128 characters (encrypted value must fit varchar(256))", () => {
    expect(
      createApplicationSchema.safeParse({
        ...base,
        callbackSecret: "a".repeat(128),
      }).success,
    ).toBe(true);
    expect(
      createApplicationSchema.safeParse({
        ...base,
        callbackSecret: "a".repeat(129),
      }).success,
    ).toBe(false);
    expect(
      updateApplicationSchema.safeParse({ callbackSecret: "a".repeat(129) })
        .success,
    ).toBe(false);
  });

  it("validates extraHeaders on PATCH as well as create", () => {
    expect(
      updateApplicationSchema.safeParse({ extraHeaders: "bad key=1" }).success,
    ).toBe(false);
    expect(
      updateApplicationSchema.safeParse({ extraHeaders: "tenant=acme" })
        .success,
    ).toBe(true);
  });
});

describe("SMS report ordering", () => {
  it("only allows statuses strictly below the target", () => {
    expect(statusesBelow("submitted")).toEqual(["queued", "received"]);
    expect(statusesBelow("delivered")).toEqual([
      "queued",
      "received",
      "submitted",
    ]);
    expect(statusesBelow("failed")).not.toContain("delivered");
  });
});

describe("root endpoint", () => {
  it("advertises docs and health", () => {
    expect(new RootController().root()).toEqual({
      name: "GSM2SIP Telephony",
      status: "ok",
      docs: "/docs",
      health: "/health",
      api: "/v1",
    });
  });
});

describe("WebhooksService outbox", () => {
  const add = vi.fn<(tx: Transaction, message: unknown) => Promise<void>>(
    async () => undefined,
  );
  const notify = vi.fn();
  const post = vi.fn();
  const outbox = { add, notify } as unknown as Outbox<Transaction>;
  const http = { post } as unknown as HttpClient;
  const config = {
    getOrThrow: (key: string) => {
      switch (key) {
        case "webhookSecret":
          return "test-webhook-secret";
        case "security.allowedHosts":
          return ["127.0.0.1"];
        case "security.allowInsecureWs":
          return true;
        default:
          throw new Error(`unexpected config key ${key}`);
      }
    },
  } as unknown as ConfigService<AppConfig, true>;
  const service = new WebhooksService(outbox, http, config);
  const tx = {} as Transaction;
  const payload: WebhookPayload = {
    url: "http://127.0.0.1:9/hook",
    event: "call.completed",
    at: "2026-01-01T00:00:00.000Z",
    data: { uuid: "call-1" },
  };
  const ctx = {
    message: { id: "msg-1" },
    signal: new AbortController().signal,
  } as unknown as OutboxHandlerContext;

  beforeEach(() => {
    add.mockClear();
    notify.mockClear();
    post.mockReset();
  });

  it("queues the event in the caller's transaction", async () => {
    await service.enqueue(
      tx,
      payload.url,
      payload.event,
      payload.data,
      "call-1",
    );
    expect(add).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        topic: "webhook",
        key: "call-1",
        payload: expect.objectContaining({
          url: payload.url,
          event: payload.event,
          data: payload.data,
          at: expect.any(String),
        }),
      }),
    );
  });

  it("does nothing without a URL", async () => {
    await service.enqueue(tx, null, payload.event, payload.data);
    expect(add).not.toHaveBeenCalled();
  });

  it("signs the raw body and reuses the outbox id", async () => {
    post.mockResolvedValue({ ok: true, status: 200, data: new Response() });
    await service.deliver(payload, ctx);

    const [url, options] = post.mock.calls[0];
    expect(url).toBe(payload.url);
    const headers = options.headers as Record<string, string>;
    expect(headers["X-GSM2SIP-Event"]).toBe(payload.event);
    expect(headers["X-GSM2SIP-Event-Id"]).toBe("msg-1");
    const body = options.body as string;
    expect(JSON.parse(body)).toEqual({
      id: "msg-1",
      event: payload.event,
      at: payload.at,
      data: payload.data,
    });
    expect(headers["X-GSM2SIP-Signature"]).toBe(
      createHmac("sha256", "test-webhook-secret").update(body).digest("hex"),
    );
    expect(options.signal).toBe(ctx.signal);
  });

  it("dead-letters a permanent 4xx instead of retrying", async () => {
    post.mockResolvedValue({ ok: false, status: 404, data: new Response() });
    await expect(service.deliver(payload, ctx)).rejects.toBeInstanceOf(
      NonRetryableMessageError,
    );
  });

  it("throws a retryable error for a 5xx", async () => {
    post.mockResolvedValue({ ok: false, status: 500, data: new Response() });
    await expect(service.deliver(payload, ctx)).rejects.toThrow("HTTP 500");
  });

  it("refuses a malformed URL without calling the client", async () => {
    await expect(
      service.deliver({ ...payload, url: "ftp://example.com/hook" }, ctx),
    ).rejects.toBeInstanceOf(NonRetryableMessageError);
    expect(post).not.toHaveBeenCalled();
  });
});

describe("OutboxRetentionService", () => {
  const prune = vi.fn(async () => 2);
  const purge = vi.fn(async () => 3);
  const config = (inboxDays: number, deadDays: number) =>
    ({
      getOrThrow: (key: string) =>
        key === "retention.outboxInboxDays" ? inboxDays : deadDays,
    }) as unknown as ConfigService<AppConfig, true>;

  beforeEach(() => {
    prune.mockClear();
    purge.mockClear();
  });

  it("prunes inbox records and dead letters with the configured windows", async () => {
    const service = new OutboxRetentionService(
      { prune } as unknown as OutboxInbox,
      { purge } as unknown as OutboxDeadLetters,
      config(30, 14),
    );
    await service.purge();
    expect(purge).toHaveBeenCalledWith({ failedBefore: expect.any(Date) });
    expect(prune).toHaveBeenCalledWith("30d");
  });

  it("keeps both when the window is 0", async () => {
    const service = new OutboxRetentionService(
      { prune } as unknown as OutboxInbox,
      { purge } as unknown as OutboxDeadLetters,
      config(0, 0),
    );
    await service.purge();
    expect(purge).not.toHaveBeenCalled();
    expect(prune).not.toHaveBeenCalled();
  });
});

describe("request IDs", () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  it("keeps a safe inbound id and replaces an unsafe one", () => {
    expect(requestIdFrom("req-123.abc:def")).toBe("req-123.abc:def");
    expect(requestIdFrom("bad id with spaces")).toMatch(uuid);
    expect(requestIdFrom(undefined)).toMatch(uuid);
  });
});

describe("shutdown drain", () => {
  const session = (uuid: string) =>
    ({
      callUuid: uuid,
      direction: "outbound",
      gsmChannelId: `gsm-${uuid}`,
      appChannelId: `app-${uuid}`,
      answered: false,
      ended: false,
      extraHeaders: null,
    }) as CallSession;

  it("stops new calls once draining", async () => {
    const sessions = new CallSessions();
    sessions.beginDrain();
    const calls = new CallsService(
      {} as never,
      {} as never,
      {} as never,
      sessions,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(calls.create({} as never)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("finalizes every live call on shutdown", async () => {
    const sessions = new CallSessions();
    const s = session("11111111-1111-4111-8111-111111111111");
    sessions.add(s);
    const life = new CallLifecycleService(
      {} as never,
      {} as never,
      sessions,
      {} as never,
      {} as never,
      {} as never,
    );
    const finalize = vi
      .spyOn(life, "safeFinalize")
      .mockResolvedValue(undefined);
    await life.beforeApplicationShutdown("SIGTERM");
    expect(sessions.isDraining()).toBe(true);
    expect(finalize).toHaveBeenCalledWith(s, { cause: 16, source: "api" });
  });

  it("keeps the answered flag when the DB write fails", async () => {
    const sessions = new CallSessions();
    const life = new CallLifecycleService(
      {
        transaction: async () => {
          throw new Error("db down");
        },
      } as never,
      {} as never,
      sessions,
      {} as never,
      {} as never,
      {} as never,
    );
    const s = session("22222222-2222-4222-8222-222222222222");
    await expect(life.markAnswered(s)).rejects.toThrow("db down");
    expect(s.answered).toBe(true);
  });
});

describe("callbacks without a secret", () => {
  const config = {
    getOrThrow: (key: string) => {
      if (key === "security.credentialKey")
        return "test-credential-key-0123456789abcdef";
      if (key === "security.allowedHosts") return ["127.0.0.1"];
      if (key === "security.allowInsecureWs") return true;
      throw new Error(`unexpected config ${key}`);
    },
  } as unknown as ConfigService<AppConfig, true>;

  it("appends params to a GET callback even when no secret is set", async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    const http = {
      request: async (url: string, opts: { method: string; body?: string }) => {
        seen.push({ url, method: opts.method, body: opts.body });
        return {
          ok: true,
          status: 200,
          data: { body: { cancel: async () => undefined } },
        };
      },
    } as unknown as HttpClient;
    const svc = new CallbacksService(http, config, new CallbackSigner(config));
    svc.notify(
      null,
      { url: "http://127.0.0.1:9/hook?x=1", method: "GET" },
      { A: "1", B: "2" },
      "test",
    );
    for (let i = 0; i < 100 && !seen.length; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(seen[0]).toMatchObject({
      url: "http://127.0.0.1:9/hook?x=1&A=1&B=2",
      method: "GET",
    });
  });
});
