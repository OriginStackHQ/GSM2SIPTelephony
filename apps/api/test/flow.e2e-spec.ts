/**
 * End-to-end against a REAL Postgres (drizzle migrations for control + ps_* tables) and a FAKE ARI server.
 * Skipped unless E2E_DATABASE_URL is set:
 *   E2E_DATABASE_URL=postgresql://gsm2sip:gsm2sip@127.0.0.1:5432/gsm2sip pnpm test:e2e
 * It verifies our side of the contract (REST calls we make, events we react to);
 * it cannot prove Asterisk itself behaves as assumed.
 */
import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createPool, runMigrations } from "@gsm2sip-telephony/database";
import { ZodValidationPipe } from "nestjs-zod";
import { Pool } from "pg";
import { FakeAri } from "./support/fake-ari.js";
import { waitFor } from "./support/wait-for.js";

const d = process.env.E2E_DATABASE_URL ? describe : describe.skip;
const API_KEY = "test-api-key-0123456789";

d("control plane flow", () => {
  let app: INestApplication;
  let pool: Pool;
  let base: string;

  const q = async (text: string, params: unknown[] = []) =>
    (await pool.query(text, params)).rows as any[];
  const ari = new FakeAri();

  const api = async (
    method: string,
    path: string,
    body?: unknown,
    key = API_KEY,
  ) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "X-API-Key": key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : undefined };
  };

  const NUMBER = "+919876543210";
  const NUMBER_2 = "+919876543211";
  const CALLER = "+14155550100";
  let gatewayId: string;
  let appA: string;
  let appB: string;

  beforeAll(async () => {
    await ari.start();
    Object.assign(process.env, {
      API_KEY,
      WEBHOOK_SECRET: "test-webhook-secret",
      DATABASE_URL: process.env.E2E_DATABASE_URL,
      ARI_URL: `http://127.0.0.1:${ari.port}`,
      ARI_USER: "u",
      ARI_PASSWORD: "p",
      ARI_APP: "gsm2sip",
      SIP_PUBLIC_HOST: "192.168.1.100",
    });
    // The API does not migrate on boot; apply migrations before it starts.
    const setupPool = createPool({
      connectionString: process.env.DATABASE_URL,
    });
    try {
      await runMigrations(setupPool);
    } finally {
      await setupPool.end();
    }
    // required lazily so the env above is in place
    const { AppModule } = await import("../src/app.module.js");
    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ZodValidationPipe());
    await app.init();
    await app.listen(0);
    base = (await app.getUrl()).replace("[::1]", "127.0.0.1");
    pool = new Pool({
      connectionString: process.env.E2E_DATABASE_URL,
    });
    await q(
      "TRUNCATE calls, messages, routes, numbers, applications, gateways, ps_endpoint_id_ips, ps_endpoints, ps_aors, ps_auths, ps_contacts CASCADE",
    );
    await waitFor(() => ari.connected, "ARI websocket");
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await ari.stop();
    await pool?.end();
  });

  const last = (m: string, re: RegExp) => ari.find(m, re).at(-1)!;

  // ---------------------------------------------------------------- auth
  it("rejects requests without the API key, allows /health", async () => {
    expect((await api("GET", "/v1/gateways", undefined, "")).status).toBe(401);
    expect((await api("GET", "/health", undefined, "")).status).toBe(200);
  });

  // ---------------------------------------------------------------- M5 gateways
  it("M5: creating a gateway provisions ps_* rows and subscribes to its endpoint; the password is never returned", async () => {
    const r = await api("POST", "/v1/gateways", {
      name: "gsm-1",
      sipUser: "1001",
      sipPassword: "Gate1001PassWord",
    });
    expect(r.status).toBe(201);
    expect(JSON.stringify(r.body)).not.toMatch(/Gate1001PassWord/);
    gatewayId = r.body.id;
    expect(
      (
        await q(`SELECT username,password FROM ps_auths WHERE id='1001-auth'`)
      )[0],
    ).toEqual({ username: "1001", password: "Gate1001PassWord" });
    expect(
      (
        await q(
          `SELECT context,message_context,identify_by,allow FROM ps_endpoints WHERE id='1001'`,
        )
      )[0],
    ).toEqual({
      context: "from-gsm",
      message_context: "sms-sink",
      identify_by: "username",
      allow: "g722,ulaw,alaw",
    });
    expect(
      await q(`SELECT 1 FROM ps_endpoint_id_ips WHERE endpoint='1001'`),
    ).toHaveLength(0);
    expect(
      (
        await q(
          `SELECT qualify_frequency,max_contacts FROM ps_aors WHERE id='1001'`,
        )
      )[0],
    ).toEqual({ qualify_frequency: 30, max_contacts: 1 });
    expect(last("POST", /subscription/).query.eventSource).toBe(
      "endpoint:PJSIP/1001",
    );
    expect(ari.find("PUT", /modules\/res_pjsip/).length).toBeGreaterThan(0);
  });

  it("rejects weak passwords and duplicates", async () => {
    expect(
      (
        await api("POST", "/v1/gateways", {
          name: "x",
          sipUser: "1002",
          sipPassword: "short",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api("POST", "/v1/gateways", {
          name: "gsm-1",
          sipUser: "1009",
          sipPassword: "Gate1001PassWord",
        })
      ).status,
    ).toBe(409);
  });

  it("re-provisioning updates existing realtime rows; host is not part of the API", async () => {
    expect(
      (
        await api("PATCH", `/v1/gateways/${gatewayId}`, {
          host: "10.1.2.0/24",
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await api("PATCH", `/v1/gateways/${gatewayId}`, {
          sipPassword: "Gate1001NewPassWord",
        })
      ).status,
    ).toBe(200);
    expect(
      (await q(`SELECT password FROM ps_auths WHERE id='1001-auth'`))[0]
        .password,
    ).toBe("Gate1001NewPassWord");
    expect(
      (
        await q(
          `SELECT max_contacts,qualify_frequency FROM ps_aors WHERE id='1001'`,
        )
      )[0],
    ).toEqual({ max_contacts: 1, qualify_frequency: 30 });

    // restore the password the other tests were created with
    await api("PATCH", `/v1/gateways/${gatewayId}`, {
      sipPassword: "Gate1001PassWord",
    });
  });

  it("provisioning keeps no source-address identify row for an endpoint", async () => {
    await q(
      `INSERT INTO ps_endpoint_id_ips (id, endpoint, "match")
       VALUES ('1001-identify', '1001', '10.9.8.7')
       ON CONFLICT (id) DO UPDATE SET "match"=EXCLUDED."match"`,
    );
    expect(
      await q(`SELECT 1 FROM ps_endpoint_id_ips WHERE endpoint='1001'`),
    ).toHaveLength(1);

    await api("PATCH", `/v1/gateways/${gatewayId}`, {
      sipPassword: "Gate1001PassWord",
    });

    expect(
      await q(`SELECT 1 FROM ps_endpoint_id_ips WHERE endpoint='1001'`),
    ).toHaveLength(0);
    expect(
      (await q(`SELECT identify_by FROM ps_endpoints WHERE id='1001'`))[0]
        .identify_by,
    ).toBe("username");
  });

  // ---------------------------------------------------------------- objects
  it("creates applications and numbers; enforces strict E.164 and validates targets", async () => {
    const a = await api("POST", "/v1/applications", {
      name: "ivr",
      targetType: "websocket",
      targetUri: "pipecat",
      webhookUrl: "https://127.0.0.1:9/hook",
      extraHeaders: "customerId=12345,language=es",
    });
    const b = await api("POST", "/v1/applications", {
      name: "support",
      targetType: "sip",
      targetUri: "PJSIP/2000",
    });
    expect([a.status, b.status]).toEqual([201, 201]);
    appA = a.body.id;
    appB = b.body.id;
    expect(
      (
        await api("POST", "/v1/applications", {
          name: "bad",
          targetType: "sip",
          targetUri: "sip:x@y",
        })
      ).status,
    ).toBe(400);

    const gws = await api("GET", "/v1/gateways");
    gatewayId = gws.body[0].id;
    expect(
      (
        await api("POST", "/v1/numbers", {
          msisdn: "9876543210",
          gatewayId: gatewayId,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api("POST", "/v1/numbers", {
          msisdn: NUMBER,
          gatewayId: gatewayId,
          applicationId: appA,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api("POST", "/v1/numbers", {
          msisdn: NUMBER_2,
          gatewayId: gatewayId,
        })
      ).status,
    ).toBe(201);
  });

  // ---------------------------------------------------------------- M2 inbound
  let inboundUuid: string;
  it("M2: inbound call -> rings caller, originates the application leg, answers + bridges when it answers", async () => {
    ari.calls.length = 0;
    ari.emit({
      type: "StasisStart",
      args: ["inbound", NUMBER, CALLER, "PJSIP/1001"],
      channel: { id: "gsm-in-1", name: "PJSIP/1001-0001", state: "Ring" },
    });

    const orig = await waitFor(
      () => ari.find("POST", /^\/channels$/)[0],
      "app leg originate",
    );
    expect(orig.query.endpoint).toMatch(
      /^WebSocket\/pipecat\/c\(slin16\)v\(callId=.+,toNumber=%2B919876543210,fromNumber=%2B14155550100,gateway=PJSIP%2F1001,direction=inbound,extraHeaders=customerId%3D12345%2Clanguage%3Des\)$/,
    );
    expect(orig.query.appArgs).toMatch(/^app-leg,/);
    expect(ari.find("POST", /channels\/gsm-in-1\/ring/)).toHaveLength(1);
    expect(ari.find("POST", /channels\/gsm-in-1\/answer/)).toHaveLength(0); // must NOT answer before the app does

    inboundUuid = orig.query.appArgs.split(",")[1];
    expect((await api("GET", `/v1/calls/${inboundUuid}`)).body.status).toBe(
      "ringing",
    );

    ari.emit({
      type: "StasisStart",
      args: ["app-leg", inboundUuid],
      channel: { id: orig.query.channelId, name: "WebSocket/x", state: "Up" },
    });
    await waitFor(
      () => ari.find("POST", /channels\/gsm-in-1\/answer/)[0],
      "answer caller",
    );
    const joined = await waitFor(
      () =>
        ari
          .find("POST", /addChannel/)
          .find((c) => c.query.channel === `gsm-in-1,${orig.query.channelId}`),
      "caller joined bridge",
    );
    expect(joined.query.channel).toBe(`gsm-in-1,${orig.query.channelId}`);
    await waitFor(
      async () =>
        (await api("GET", `/v1/calls/${inboundUuid}`)).body.status ===
        "in-progress",
      "in-progress",
    );
  });

  it("call completes (with CDR fields) when the caller hangs up", async () => {
    ari.emit({
      type: "ChannelDestroyed",
      cause: 16,
      cause_txt: "Normal",
      channel: { id: "gsm-in-1", name: "x", state: "Up" },
    });
    const c = await waitFor(async () => {
      const r = (await api("GET", `/v1/calls/${inboundUuid}`)).body;
      return r.status === "completed" ? r : null;
    }, "completed");
    expect(c).toMatchObject({
      direction: "inbound",
      fromNumber: CALLER,
      toNumber: NUMBER,
      number: NUMBER,
      hangupCause: 16,
      hangupSource: "gsm",
    });
    expect(c.answeredAt).toBeTruthy();
    expect(c.endedAt).toBeTruthy();
    expect(ari.find("DELETE", /^\/bridges\//).length).toBeGreaterThan(0);
  });

  it("unrouted number is hung up with cause 21 and recorded", async () => {
    ari.calls.length = 0;
    ari.emit({
      type: "StasisStart",
      args: ["inbound", "+10000000000", CALLER, "PJSIP/1001"],
      channel: { id: "gsm-in-x", name: "x", state: "Ring" },
    });
    const del = await waitFor(
      () => ari.find("DELETE", /channels\/gsm-in-x/)[0],
      "hangup",
    );
    expect(del.query.reason_code).toBe("21");
    const calls = (await api("GET", "/v1/calls?status=failed")).body;
    expect(calls.some((c: any) => c.hangupSource === "unrouted")).toBe(true);
  });

  // ---------------------------------------------------------------- M6 rebinding
  it("M6: rebinding a number applies to the next call with no reload", async () => {
    expect(
      (
        await api("PATCH", `/v1/numbers/${encodeURIComponent(NUMBER)}`, {
          applicationId: appB,
        })
      ).status,
    ).toBe(200);
    ari.calls.length = 0;
    ari.emit({
      type: "StasisStart",
      args: ["inbound", NUMBER, CALLER, "PJSIP/1001"],
      channel: { id: "gsm-in-2", name: "x", state: "Ring" },
    });
    const orig = await waitFor(
      () => ari.find("POST", /^\/channels$/)[0],
      "app leg originate",
    );
    expect(orig.query.endpoint).toBe("PJSIP/2000");
    expect(ari.find("PUT", /modules/)).toHaveLength(0);
    // caller gives up before the app answers
    ari.emit({
      type: "ChannelDestroyed",
      cause: 16,
      cause_txt: "x",
      channel: { id: "gsm-in-2", name: "x", state: "Ring" },
    });
    const uuid = orig.query.appArgs.split(",")[1];
    await waitFor(
      async () =>
        (await api("GET", `/v1/calls/${uuid}`)).body.status === "cancelled",
      "cancelled",
    );
  });

  it("inbound: a refused application leg hangs up the caller and marks the call failed", async () => {
    // make the fake refuse the next originate
    const orig = (ari as any).handle.bind(ari);
    (ari as any).handle = async (req: any, res: any) => {
      if (req.method === "POST" && req.url.startsWith("/ari/channels?")) {
        res.writeHead(500);
        return void res.end("boom");
      }
      return orig(req, res);
    };
    ari.calls.length = 0;
    await api("PATCH", `/v1/numbers/${encodeURIComponent(NUMBER)}`, {
      applicationId: appA,
    });
    ari.emit({
      type: "StasisStart",
      args: ["inbound", NUMBER, CALLER, "PJSIP/1001"],
      channel: { id: "gsm-in-3", name: "x", state: "Ring" },
    });
    const del = await waitFor(
      () => ari.find("DELETE", /channels\/gsm-in-3/)[0],
      "caller hangup",
    );
    expect(del.query.reason_code).toBe("38");
    (ari as any).handle = orig;
  });

  // ---------------------------------------------------------------- M3 outbound
  let outUuid: string;
  it("M3: outbound call dials through the chosen number with BOTH X-GSM headers, then bridges the application", async () => {
    ari.calls.length = 0;
    const r = await api("POST", "/v1/calls", {
      fromNumber: NUMBER,
      toNumber: CALLER,
      applicationId: appA,
      extraHeaders: "campaign=spring",
    });
    expect(r.status).toBe(201);
    outUuid = r.body.uuid;

    const o = ari.find("POST", /^\/channels$/)[0];
    expect(o.query.endpoint).toBe(`PJSIP/${CALLER}@1001`);
    expect(o.query.appArgs).toBe(`outbound,${outUuid}`);
    expect(o.body.variables).toEqual({
      "PJSIP_HEADER(add,X-GSM-From)": NUMBER,
      "PJSIP_HEADER(add,X-GSM-To)": CALLER,
    });

    ari.emit({
      type: "ChannelStateChange",
      channel: { id: o.query.channelId, name: "x", state: "Ringing" },
    });
    await waitFor(
      async () =>
        (await api("GET", `/v1/calls/${outUuid}`)).body.status === "ringing",
      "ringing",
    );

    ari.emit({
      type: "StasisStart",
      args: ["outbound", outUuid],
      channel: { id: o.query.channelId, name: "x", state: "Up" },
    });
    const leg = await waitFor(
      () => ari.find("POST", /^\/channels$/)[1],
      "app leg originate",
    );
    expect(leg.query.endpoint).toContain("WebSocket/pipecat/");
    expect(leg.query.endpoint).toContain("extraHeaders=campaign%3Dspring"); // per-call override wins
    expect(leg.query.channelId).toBe(`app-${outUuid}`);
    ari.emit({
      type: "StasisStart",
      args: ["app-leg", outUuid],
      channel: { id: leg.query.channelId, name: "x", state: "Up" },
    });
    await waitFor(
      () =>
        ari
          .find("POST", /addChannel/)
          .some((c) => c.query.channel === `app-${outUuid}`),
      "app joined bridge",
    );
    expect((await api("GET", `/v1/calls/${outUuid}`)).body.status).toBe(
      "in-progress",
    );
  });

  it("transfer swaps the application leg without dropping the GSM leg", async () => {
    ari.calls.length = 0;
    expect(
      (
        await api("POST", `/v1/calls/${outUuid}`, {
          action: "transfer",
          applicationId: appB,
        })
      ).status,
    ).toBe(200);
    const leg = await waitFor(
      () => ari.find("POST", /^\/channels$/)[0],
      "transfer leg",
    );
    expect(leg.query.endpoint).toBe("PJSIP/2000");
    ari.emit({
      type: "StasisStart",
      args: ["transfer-leg", outUuid],
      channel: { id: leg.query.channelId, name: "x", state: "Up" },
    });
    await waitFor(
      () => ari.find("DELETE", new RegExp(`channels/app-${outUuid}$`))[0],
      "old leg hung up",
    );
    // the old leg's destruction must NOT end the call
    ari.emit({
      type: "ChannelDestroyed",
      cause: 16,
      cause_txt: "x",
      channel: { id: `app-${outUuid}`, name: "x", state: "Up" },
    });
    await new Promise((r) => setTimeout(r, 150));
    const c = (await api("GET", `/v1/calls/${outUuid}`)).body;
    expect(c.status).toBe("in-progress");
    expect(c.applicationId).toBe(appB);
  });

  it("hangup via API completes the call and tears both legs down", async () => {
    ari.calls.length = 0;
    const r = await api("POST", `/v1/calls/${outUuid}`, { action: "hangup" });
    expect(r.body.status).toBe("completed");
    expect(ari.find("DELETE", /^\/channels\//).length).toBeGreaterThanOrEqual(
      2,
    );
    expect(
      (await api("POST", `/v1/calls/${outUuid}`, { action: "hangup" })).status,
    ).toBe(409);
  });

  it("outbound busy is recorded as busy", async () => {
    ari.calls.length = 0;
    const r = await api("POST", "/v1/calls", {
      fromNumber: NUMBER_2,
      toNumber: CALLER,
      applicationId: appB,
    }); // NUMBER_2 has no app: not authorised yet
    expect(r.status).toBe(403);
    await api("POST", `/v1/applications/${appB}/routes`, {
      msisdn: NUMBER_2,
      direction: "outbound",
    });
    const ok = await api("POST", "/v1/calls", {
      fromNumber: NUMBER_2,
      toNumber: CALLER,
      applicationId: appB,
    });
    expect(ok.status).toBe(201);
    const chan = ari.find("POST", /^\/channels$/)[0].query.channelId;
    ari.emit({
      type: "ChannelDestroyed",
      cause: 17,
      cause_txt: "Busy",
      channel: { id: chan, name: "x", state: "Ring" },
    });
    await waitFor(
      async () =>
        (await api("GET", `/v1/calls/${ok.body.uuid}`)).body.status === "busy",
      "busy",
    );
  });

  it("validates outbound input", async () => {
    expect(
      (
        await api("POST", "/v1/calls", {
          fromNumber: "123",
          toNumber: CALLER,
          applicationId: appA,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api("POST", "/v1/calls", {
          fromNumber: "+10000000001",
          toNumber: CALLER,
          applicationId: appA,
        })
      ).status,
    ).toBe(400); // unknown number
  });

  // ---------------------------------------------------------------- M4 SMS
  it("M4: inbound SMS is stored once (gateway retries are de-duplicated)", async () => {
    const id = "11111111-2222-4333-8444-555555555555";
    const ev = {
      type: "TextMessageReceived",
      endpoint: { technology: "PJSIP", resource: "1001" },
      message: {
        from: `sip:${CALLER}@x`,
        to: "sip:1001@x",
        body: "hello \u0928\u092e\u0938\u094d\u0924\u0947",
        variables: [
          { key: "X-SMS-Id", value: id },
          { key: "X-SMS-From", value: CALLER },
          { key: "X-SMS-To", value: NUMBER },
          { key: "X-SMS-Parts", value: "1" },
        ],
      },
    };
    ari.emit(ev);
    ari.emit(ev);
    const m = await waitFor(
      async () =>
        (await api("GET", `/v1/messages/${id}`)).body.uuid
          ? (await api("GET", `/v1/messages/${id}`)).body
          : null,
      "inbound sms",
    );
    expect(m).toMatchObject({
      direction: "inbound",
      fromNumber: CALLER,
      toNumber: NUMBER,
      status: "received",
      parts: 1,
      body: "hello \u0928\u092e\u0938\u094d\u0924\u0947",
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(
      (await q(`SELECT count(*)::int c FROM messages WHERE uuid=$1`, [id]))[0]
        .c,
    ).toBe(1);
  });

  let smsId: string;
  it("M4: outbound SMS goes out as MESSAGE with X-SMS-* headers; delivery reports advance (never regress) the status", async () => {
    ari.calls.length = 0;
    const r = await api("POST", "/v1/messages", {
      fromNumber: NUMBER,
      toNumber: CALLER,
      text: "hi there",
    });
    expect(r.status).toBe(202);
    smsId = r.body.uuid;
    const s = ari.find("PUT", /sendMessage/)[0];
    expect(s.query).toMatchObject({
      to: "pjsip:1001",
      from: `sip:${NUMBER}@192.168.1.100`,
      body: "hi there",
    });
    expect(s.body.variables).toEqual({
      "X-SMS-Id": smsId,
      "X-SMS-From": NUMBER,
      "X-SMS-To": CALLER,
    });

    const report = (event: string, extra: any[] = []) =>
      ari.emit({
        type: "TextMessageReceived",
        endpoint: { technology: "PJSIP", resource: "1001" },
        message: {
          from: `sip:${NUMBER}@x`,
          to: "sip:1001@x",
          body: "{}",
          variables: [
            { key: "X-SMS-Id", value: smsId },
            { key: "X-SMS-Event", value: event },
            { key: "X-SMS-From", value: NUMBER },
            { key: "X-SMS-To", value: CALLER },
            ...extra,
          ],
        },
      });
    const status = async () =>
      (await api("GET", `/v1/messages/${smsId}`)).body.status;
    report("submitted", [{ key: "X-SMS-Parts", value: "1" }]);
    await waitFor(async () => (await status()) === "submitted", "submitted");
    report("delivered");
    await waitFor(async () => (await status()) === "delivered", "delivered");
    report("submitted"); // late / retried report must not regress
    await new Promise((r) => setTimeout(r, 150));
    expect(await status()).toBe("delivered");
  });

  it("a queued SMS past the gateway's retention is failed instead of staying queued forever", async () => {
    const staleId = "11111111-1111-4111-8111-111111111111";
    const freshId = "22222222-2222-4222-8222-222222222222";
    await q(
      `INSERT INTO messages (uuid, direction, from_number, to_number, body, status, created_at, updated_at)
       VALUES ($1, 'outbound', $2, $3, 'stale', 'queued', now() - interval '26 hours', now()),
              ($4, 'outbound', $2, $3, 'fresh', 'queued', now(), now())`,
      [staleId, NUMBER, CALLER, freshId],
    );
    const { MessagesService } =
      await import("../src/modules/messages/messages.service.js");
    await app.get(MessagesService).sweepStaleOutbound();

    expect((await api("GET", `/v1/messages/${staleId}`)).body).toMatchObject({
      status: "failed",
      error: "no report from gateway",
    });
    expect((await api("GET", `/v1/messages/${freshId}`)).body.status).toBe(
      "queued",
    );
  });

  it("SMS from an unknown number or unauthorised application is refused", async () => {
    expect(
      (
        await api("POST", "/v1/messages", {
          fromNumber: "+10000000001",
          toNumber: CALLER,
          text: "x",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api("POST", "/v1/messages", {
          fromNumber: NUMBER,
          toNumber: CALLER,
          text: "x",
          applicationId: appB,
        })
      ).status,
    ).toBe(403); // appB: only NUMBER_2 outbound
  });

  // ---------------------------------------------------------------- announcement
  it("gateway announcement records device info and auto-creates announced numbers", async () => {
    const NEW = "+919876500000";
    ari.emit({
      type: "TextMessageReceived",
      endpoint: { technology: "PJSIP", resource: "1001" },
      message: {
        from: "sip:x@y",
        to: "sip:1001@x",
        body: "{}",
        variables: [
          { key: "X-GW-Event", value: "registered" },
          { key: "X-GW-Model", value: "Pixel 6" },
          { key: "X-GW-Number-0", value: NUMBER },
          { key: "X-GW-Number-1", value: NEW },
          { key: "X-GW-Numbers", value: "2" },
        ],
      },
    });
    await waitFor(
      async () =>
        (await api("GET", `/v1/numbers/${encodeURIComponent(NEW)}`)).status ===
        200,
      "number discovered",
    );
    const g = (await api("GET", `/v1/gateways/${gatewayId}`)).body;
    expect(g.deviceInfo["x-gw-model"]).toBe("Pixel 6");
    expect(g.lastAnnouncedAt).toBeTruthy();
  });

  // ---------------------------------------------------------------- restart safety
  it("disabling a gateway removes its realtime rows", async () => {
    expect(
      (await api("PATCH", `/v1/gateways/${gatewayId}`, { enabled: false }))
        .status,
    ).toBe(200);
    expect(
      (await q(`SELECT count(*)::int c FROM ps_endpoints WHERE id='1001'`))[0]
        .c,
    ).toBe(0);
    expect(
      (await api("PATCH", `/v1/gateways/${gatewayId}`, { enabled: true }))
        .status,
    ).toBe(200);
    expect(
      (await q(`SELECT count(*)::int c FROM ps_endpoints WHERE id='1001'`))[0]
        .c,
    ).toBe(1);
  });
});
