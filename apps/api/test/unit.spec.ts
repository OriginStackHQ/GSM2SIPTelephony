import { resolveEndStatus } from "../src/modules/calls/call-status.js";
import {
  buildAppDial,
  buildGsmDial,
  normalizeEndpoint,
} from "../src/modules/calls/dial-string.js";
import { isE164 } from "../src/common/utils/e164.js";
import { updateApplicationSchema } from "../src/modules/applications/dto/applications.dto.js";
import { updateGatewaySchema } from "../src/modules/gateways/dto/gateways.dto.js";
import {
  canAdvance,
  headerMap,
  reportStatus,
} from "../src/modules/messages/sms-headers.js";
import { updateNumberSchema } from "../src/modules/numbers/dto/numbers.dto.js";
import { RootController } from "../src/root.controller.js";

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
  };

  it("websocket target keeps the v() contract of the old dialplan", () => {
    expect(
      buildAppDial({ targetType: "websocket", targetUri: "pipecat" }, ctx),
    ).toBe(
      "WebSocket/pipecat/c(slin16)v(callId=u-1,toNumber=%2B911111111111,fromNumber=%2B922222222222,gateway=PJSIP%2F1001,direction=outbound)",
    );
  });
  it("websocket target forwards Plivo-style extraHeaders as a v() variable", () => {
    expect(
      buildAppDial(
        { targetType: "websocket", targetUri: "pipecat" },
        { ...ctx, extraHeaders: "customerId=12345,language=es" },
      ),
    ).toBe(
      "WebSocket/pipecat/c(slin16)v(callId=u-1,toNumber=%2B911111111111,fromNumber=%2B922222222222,gateway=PJSIP%2F1001,direction=outbound,extraHeaders=customerId%3D12345%2Clanguage%3Des)",
    );
  });
  it("sip target is used verbatim", () => {
    expect(
      buildAppDial({ targetType: "sip", targetUri: "PJSIP/2000" }, ctx),
    ).toBe("PJSIP/2000");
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
  it("never moves a message backwards or off a final state", () => {
    expect(canAdvance("queued", "submitted")).toBe(true);
    expect(canAdvance("submitted", "delivered")).toBe(true);
    expect(canAdvance("delivered", "submitted")).toBe(false);
    expect(canAdvance("failed", "delivered")).toBe(false);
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

  it("number applicationId accepts null (unbind)", () => {
    expect(ok(updateNumberSchema, { applicationId: null })).toBe(true);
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
