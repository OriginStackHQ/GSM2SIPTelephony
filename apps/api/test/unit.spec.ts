import { ServiceUnavailableException } from "@nestjs/common";
import { requestIdFrom } from "../src/common/logging/request-id.middleware.js";
import {
  hangupSourceName,
  resolveEndStatus,
} from "../src/modules/calls/call-status.js";
import { CallLifecycleService } from "../src/modules/calls/call-lifecycle.service.js";
import { CallCallbacksService } from "../src/modules/calls/call-callbacks.service.js";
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
import {
  clampLimit,
  clampOffset,
  pageEnvelope,
} from "../src/common/utils/pagination.js";
import {
  createApplicationSchema,
  updateApplicationSchema,
} from "../src/modules/applications/dto/applications.dto.js";
import { CallbackSigner } from "../src/modules/callbacks/callback-signer.js";
import { CallbacksService } from "../src/modules/callbacks/callbacks.service.js";
import { messageCallback } from "../src/modules/messages/message-callback.js";
import { parseAnswer } from "../src/modules/calls/answer.js";
import { appendExtraHeaders } from "../src/modules/calls/answer-url.service.js";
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
import {
  parseWav,
  recordingStorageKey,
  wavDurationMs,
} from "../src/modules/recordings/recording-file.js";
import {
  plivoTimestamp,
  roundedDurationSeconds,
  toRecordingObject,
} from "../src/modules/recordings/recording-object.js";
import {
  listRecordingsSchema,
  startRecordingSchema,
} from "../src/modules/recordings/dto/recordings.dto.js";
import { makeWav } from "./support/wav.js";
import { RootController } from "../src/root.controller.js";
import { signV3, v3Payload } from "@gsm2sip-telephony/callback-signature";
import { ConfigService } from "@nestjs/config";
import type { HttpClient } from "@nestjs/http-client";
import type { AppConfig } from "../src/config/configuration.js";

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
  it("dials the stable edge section with the grant", () => {
    expect(buildAppDial(ctx)).toBe(
      "WebSocket/edge/c(ulaw)v(grant=grant-1,callId=u-1,toNumber=%2B911111111111,fromNumber=%2B922222222222,gateway=PJSIP%2F1001,direction=outbound)f(json)",
    );
  });
  it("forwards wire-style extraHeaders", () => {
    expect(
      buildAppDial({
        ...ctx,
        extraHeaders: "customerId=12345,language=es",
      }),
    ).toBe(
      "WebSocket/edge/c(ulaw)v(grant=grant-1,callId=u-1,toNumber=%2B911111111111,fromNumber=%2B922222222222,gateway=PJSIP%2F1001,direction=outbound,extraHeaders=customerId%3D12345%2Clanguage%3Des)f(json)",
    );
  });
  it("requires a grant", () => {
    expect(() => buildAppDial({ ...ctx, grantId: undefined })).toThrow(/grant/);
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
  it("accepts an https Answer URL and rejects a section name", () => {
    expect(
      createApplicationSchema.safeParse({
        name: "voice-app",
        answerUrl: "https://app.example.com/answer",
      }).success,
    ).toBe(true);
    expect(
      createApplicationSchema.safeParse({
        name: "voice-app",
        answerUrl: "pipecat",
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
          answerUrl,
        }).success,
      ).toBe(false);
  });

  it("accepts a fallback Answer URL", () => {
    expect(
      createApplicationSchema.safeParse({
        name: "voice-app",
        answerUrl: "https://app.example.com/answer",
        fallbackAnswerUrl: "https://app.example.com/fallback",
      }).success,
    ).toBe(true);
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

  it("parses a <Record> element alongside <Stream>", () => {
    expect(
      parseAnswer(
        `<Response><Record recordSession="true" maxLength="30" timeout="5" finishOnKey="#" playBeep="false" fileFormat="wav" callbackUrl="https://app.example.com/rec" callbackMethod="GET"/><Stream>wss://x</Stream></Response>`,
      ),
    ).toMatchObject({
      uri: "wss://x",
      record: {
        recordSession: true,
        maxLength: 30,
        timeout: 5,
        finishOnKey: "#",
        playBeep: false,
        fileFormat: "wav",
        callbackUrl: "https://app.example.com/rec",
        callbackMethod: "GET",
      },
    });
  });

  it("rejects multiple <Record> elements and a standalone <Record>", () => {
    expect(() =>
      parseAnswer(
        "<Response><Record/><Record/><Stream>wss://x</Stream></Response>",
      ),
    ).toThrow(/more than one/);
    expect(() => parseAnswer("<Response><Record/></Response>")).toThrow(
      /standalone/,
    );
  });

  it("rejects malformed <Record> attributes", () => {
    expect(() =>
      parseAnswer(
        '<Response><Record playBeep="maybe"/><Stream>wss://x</Stream></Response>',
      ),
    ).toThrow(/playBeep/);
    expect(() =>
      parseAnswer(
        '<Response><Record maxLength="soon"/><Stream>wss://x</Stream></Response>',
      ),
    ).toThrow(/maxLength/);
  });

  it("parses startOnDialAnswer and the JSON record variant", () => {
    expect(
      parseAnswer(
        '<Response><Record startOnDialAnswer="true" maxLength="30"/><Stream>wss://x</Stream></Response>',
      ),
    ).toMatchObject({ record: { startOnDialAnswer: true, maxLength: 30 } });
    expect(
      parseAnswer(
        JSON.stringify({
          uri: "wss://x",
          record: { startOnDialAnswer: true, maxLength: 30, fileFormat: "wav" },
        }),
      ),
    ).toMatchObject({
      uri: "wss://x",
      record: { startOnDialAnswer: true, maxLength: 30, fileFormat: "wav" },
    });
  });

  it("requires an explicit session mode for <Record>", () => {
    expect(() =>
      parseAnswer("<Response><Record/><Stream>wss://x</Stream></Response>"),
    ).toThrow(/recordSession/);
    expect(() =>
      parseAnswer(JSON.stringify({ uri: "wss://x", record: {} })),
    ).toThrow(/recordSession/);
  });

  it("rejects non-wav or malformed <Record> timing", () => {
    expect(() =>
      parseAnswer(
        '<Response><Record recordSession="true" fileFormat="mp3"/><Stream>wss://x</Stream></Response>',
      ),
    ).toThrow(/fileFormat must be wav/);
    expect(() =>
      parseAnswer(
        '<Response><Record recordSession="true" finishOnKey="abc"/><Stream>wss://x</Stream></Response>',
      ),
    ).toThrow(/finishOnKey/);
  });
});

describe("extra headers", () => {
  it("appends each pair as its own Answer URL query parameter", () => {
    expect(
      appendExtraHeaders(
        "https://app.example.com/answer",
        "tenant=acme,lang=en",
      ),
    ).toBe("https://app.example.com/answer?tenant=acme&lang=en");
    expect(
      appendExtraHeaders("https://app.example.com/answer?x=1", "tenant=acme"),
    ).toBe("https://app.example.com/answer?x=1&tenant=acme");
    expect(
      appendExtraHeaders(
        "https://app.example.com/answer",
        "CallUUID=evil,ok=1",
      ),
    ).toBe("https://app.example.com/answer?ok=1");
  });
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
    answerUrl: "https://voice.example.com/api/calls/answer",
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

describe("Plivo pagination", () => {
  it("clamps limit and offset", () => {
    expect(clampLimit(undefined)).toBe(20);
    expect(clampLimit(5)).toBe(5);
    expect(clampLimit(100)).toBe(20);
    expect(clampLimit(0)).toBe(1);
    expect(clampOffset(undefined)).toBe(0);
    expect(clampOffset(-5)).toBe(0);
    expect(clampOffset(40)).toBe(40);
  });

  it("builds a Plivo envelope with next/previous URLs", () => {
    const page = pageEnvelope("/v1/calls", { status: "completed" }, 1, 0, 3, [
      { uuid: "a" },
    ]);
    expect(page.api_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(page.meta).toMatchObject({ limit: 1, offset: 0, total_count: 3 });
    expect(page.meta.next).toBe("/v1/calls?status=completed&limit=1&offset=1");
    expect(page.meta.previous).toBeNull();
    expect(page.objects).toEqual([{ uuid: "a" }]);
  });

  it("returns a previous link on later pages", () => {
    const page = pageEnvelope("/v1/calls", {}, 1, 2, 3, []);
    expect(page.meta.previous).toBe("/v1/calls?limit=1&offset=1");
    expect(page.meta.next).toBeNull();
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
  it("inbound: caller hangs up early = canceled, app leg dies = failed, unrouted = failed", () => {
    expect(resolveEndStatus({ ...i, cause: 16, source: "gsm" })).toBe(
      "canceled",
    );
    expect(resolveEndStatus({ ...i, cause: 38, source: "app" })).toBe("failed");
    expect(resolveEndStatus({ ...i, cause: 21, source: "unrouted" })).toBe(
      "failed",
    );
  });
  it("api hangup before answer = canceled", () =>
    expect(resolveEndStatus({ ...o, cause: 16, source: "api" })).toBe(
      "canceled",
    ));
});

describe("hangupSourceName", () => {
  it("maps the human GSM leg by direction", () => {
    expect(hangupSourceName("gsm", "inbound")).toBe("Caller");
    expect(hangupSourceName("gsm", "outbound")).toBe("Callee");
  });
  it("maps an app-initiated hangup to the platform, not the callee", () => {
    expect(hangupSourceName("app", "outbound")).toBe("GSM2SIP");
    expect(hangupSourceName("app", "inbound")).toBe("GSM2SIP");
  });
  it("maps the remaining sources", () => {
    expect(hangupSourceName("api", "outbound")).toBe("API Request");
    expect(hangupSourceName("timeout", "outbound")).toBe("GSM2SIP");
    expect(hangupSourceName("unrouted", "inbound")).toBe("Error");
    expect(hangupSourceName("control", "outbound")).toBe("Error");
    expect(hangupSourceName("answer_url", "inbound")).toBe("Answer XML");
    expect(hangupSourceName(null, "outbound")).toBeNull();
  });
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

  it("gateway update only accepts sipPassword and enabled", () => {
    expect(ok(updateGatewaySchema, { sipPassword: "Gate1001PassWord" })).toBe(
      true,
    );
    expect(ok(updateGatewaySchema, { host: "10.0.0.1" })).toBe(false);
  });

  it("application fallbackAnswerUrl accepts null", () => {
    expect(
      ok(updateApplicationSchema, {
        fallbackAnswerUrl: null,
      }),
    ).toBe(true);
  });

  it("application messageUrl and messageMethod accept values or null", () => {
    expect(
      ok(createApplicationSchema, {
        name: "sms",
        answerUrl: "https://example.com/answer",
        messageUrl: "https://example.com/sms",
        messageMethod: "GET",
      }),
    ).toBe(true);
    expect(
      ok(updateApplicationSchema, { messageUrl: null, messageMethod: null }),
    ).toBe(true);
  });

  it("requires an Answer URL", () => {
    expect(ok(createApplicationSchema, { name: "no-answer" })).toBe(false);
    expect(
      ok(createApplicationSchema, {
        name: "ok",
        answerUrl: "https://example.com/answer",
      }),
    ).toBe(true);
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

  it("outbound SMS messageUrl is optional and validated", () => {
    const base = {
      fromNumber: "+14155550100",
      toNumber: "+919876543210",
      text: "hi",
      applicationId: "00000000-0000-4000-8000-000000000000",
    };
    expect(
      ok(sendMessageSchema, {
        ...base,
        messageUrl: "https://example.com/sms",
        messageMethod: "GET",
      }),
    ).toBe(true);
    for (const messageUrl of ["https://[", "https://exa mple.com", "ftp://x.y"])
      expect(ok(sendMessageSchema, { ...base, messageUrl })).toBe(false);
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

  it("inbound carries callback names plus Text", () => {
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

  it("outbound status uses Status and Units", () => {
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

describe("callback URL validation", () => {
  const base = {
    name: "voice-app",
    answerUrl: "https://app.example.com/answer",
  };

  it("rejects a malformed callback URL instead of crashing signV3", () => {
    for (const messageUrl of ["https://[", "https://", "https://exa mple.com"])
      expect(
        createApplicationSchema.safeParse({ ...base, messageUrl }).success,
      ).toBe(false);
  });

  it("rejects a malformed fallback Answer URL", () => {
    expect(
      createApplicationSchema.safeParse({
        ...base,
        fallbackAnswerUrl: "https://[",
      }).success,
    ).toBe(false);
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
      {} as never,
      {} as never,
    );
    await expect(calls.create("account", {} as never)).rejects.toBeInstanceOf(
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
    const svc = new CallbacksService(http, config, new CallbackSigner());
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

describe("CallCallbacksService", () => {
  it("sends HangupCauseCode and HangupSource on the hangup callback", () => {
    const seen: Array<{
      target: unknown;
      params: Record<string, unknown>;
      event: string;
    }> = [];
    const callbacks = {
      base: (
        call: {
          callUuid: string;
          fromNumber: string;
          toNumber: string;
          direction: string;
          callStatus: string;
        },
        event: string,
      ) => ({
        From: call.fromNumber,
        To: call.toNumber,
        RequestUUID: call.callUuid,
        CallUUID: call.callUuid,
        Direction: call.direction,
        Event: event,
        CallStatus: call.callStatus,
      }),
      notify: (
        _secret: unknown,
        target: unknown,
        params: Record<string, unknown>,
        event: string,
      ) => {
        seen.push({ target, params, event });
      },
    };
    const service = new CallCallbacksService(callbacks as never);
    const session = {
      media: {
        callbackSecret: "secret",
        ringUrl: null,
        ringMethod: "POST",
        hangupUrl: "https://example.com/hangup",
        hangupMethod: "POST",
      },
    } as never;
    const call = {
      uuid: "call-1",
      fromNumber: "+15551234567",
      toNumber: "+15557654321",
      direction: "outbound",
      status: "completed",
      startedAt: new Date("2026-01-01T12:00:00Z"),
      answeredAt: new Date("2026-01-01T12:00:10Z"),
      endedAt: new Date("2026-01-01T12:00:57Z"),
      hangupCause: 16,
      hangupSource: "gsm",
    } as never;

    service.hangup(session, call);

    expect(seen[0]?.params).toMatchObject({
      HangupCauseCode: 16,
      HangupCauseName: "NORMAL_CLEARING",
      HangupSource: "Callee",
      Duration: 47,
      BillDuration: 47,
      AnswerTime: "2026-01-01 12:00:10",
      EndTime: "2026-01-01 12:00:57",
    });
  });

  it("sends Duration 0 for an unanswered call", () => {
    const seen: Array<{ params: Record<string, unknown> }> = [];
    const callbacks = {
      base: (call: { callStatus: string }, event: string) => ({
        Event: event,
        CallStatus: call.callStatus,
      }),
      notify: (
        _secret: unknown,
        _target: unknown,
        params: Record<string, unknown>,
      ) => {
        seen.push({ params });
      },
    };
    const service = new CallCallbacksService(callbacks as never);
    const session = {
      media: {
        callbackSecret: "secret",
        ringUrl: null,
        ringMethod: "POST",
        hangupUrl: "https://example.com/hangup",
        hangupMethod: "POST",
      },
    } as never;
    const call = {
      uuid: "call-1",
      fromNumber: "+15551234567",
      toNumber: "+15557654321",
      direction: "outbound",
      status: "no-answer",
      startedAt: new Date("2026-01-01T12:00:00Z"),
      answeredAt: null,
      endedAt: new Date("2026-01-01T12:00:45Z"),
      hangupCause: 19,
      hangupSource: "timeout",
    } as never;

    service.hangup(session, call);

    expect(seen[0]?.params).toMatchObject({
      Duration: 0,
      BillDuration: 0,
      HangupCauseCode: 19,
      HangupCauseName: "NO_ANSWER",
      HangupSource: "GSM2SIP",
    });
  });
});

describe("recording files", () => {
  it("reads the duration from a WAV header", () => {
    expect(wavDurationMs(makeWav(2))).toBe(2000);
    expect(
      parseWav(makeWav(1, { sampleRate: 16000, channels: 2 })),
    ).toMatchObject({
      durationMs: 1000,
      sampleRate: 16000,
      channels: 2,
      bitsPerSample: 16,
    });
  });

  it("returns null for non-WAV data", () => {
    expect(parseWav(Buffer.from("definitely not a wav"))).toBeNull();
  });

  it("builds account-scoped storage keys", () => {
    expect(recordingStorageKey("recordings/", "acct", "rec", "wav")).toBe(
      "recordings/acct/rec.wav",
    );
  });
});

describe("recording object", () => {
  it("renders the Plivo-shaped fields", () => {
    const row = {
      id: "r-1",
      callUuid: "c-1",
      fileFormat: "wav",
      durationMs: 64_000,
      startMs: 1_000,
      endMs: 65_000,
      fromNumber: "+15551111111",
      toNumber: "+15552222222",
      createdAt: new Date("2026-12-08T10:00:00.000Z"),
    } as never;
    expect(
      toRecordingObject(row, {
        recordingUrl: "/v1/recordings/r-1/stream",
      }),
    ).toEqual({
      recording_id: "r-1",
      call_uuid: "c-1",
      conference_name: null,
      recording_url: "/v1/recordings/r-1/stream",
      recording_format: "wav",
      recording_type: "normal",
      recording_duration_ms: "64000.00000",
      recording_start_ms: "1000.00000",
      recording_end_ms: "65000.00000",
      from_number: "+15551111111",
      to_number: "+15552222222",
      resource_uri: "/v1/recordings/r-1",
      add_time: "2026-12-08 10:00:00.000000+00:00",
      rounded_recording_duration: 60,
    });
  });

  it("rounds durations to 60-second intervals", () => {
    expect(roundedDurationSeconds(null)).toBe(0);
    expect(roundedDurationSeconds(30_000)).toBe(60);
    expect(roundedDurationSeconds(91_000)).toBe(120);
  });

  it("formats timestamps like Plivo", () => {
    expect(plivoTimestamp(new Date("2026-01-02T03:04:05.678Z"))).toBe(
      "2026-01-02 03:04:05.678000+00:00",
    );
  });
});

describe("recording DTOs", () => {
  it("accepts and validates the start options", () => {
    expect(startRecordingSchema.safeParse({}).success).toBe(true);
    expect(
      startRecordingSchema.safeParse({
        fileFormat: "wav",
        timeLimit: 120,
        callbackUrl: "https://app.example.com/cb",
        callbackMethod: "GET",
        recordChannelType: "mono",
      }).success,
    ).toBe(true);
    for (const bad of [
      { fileFormat: "ogg" },
      { fileFormat: "mp3" },
      { timeLimit: 0 },
      { callbackUrl: "not a url" },
      { callbackMethod: "PUT" },
      { recordChannelType: "quad" },
    ])
      expect(startRecordingSchema.safeParse(bad).success).toBe(false);
  });

  it("validates list filters", () => {
    expect(
      listRecordingsSchema.parse({
        call_uuid: "00000000-0000-4000-8000-000000000000",
        from_number: "+15551234567",
        // limit/offset are parsed by ParseIntPipe, not this schema.
        limit: "5",
      }),
    ).toEqual({
      call_uuid: "00000000-0000-4000-8000-000000000000",
      from_number: "+15551234567",
    });
    expect(
      listRecordingsSchema.safeParse({ call_uuid: "not-a-uuid" }).success,
    ).toBe(false);
  });
});
