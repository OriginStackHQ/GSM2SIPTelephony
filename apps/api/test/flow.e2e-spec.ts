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
import { createHash, createHmac } from "crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "http";
import { AddressInfo } from "net";
import { Pool } from "pg";
import { v3Payload } from "@gsm2sip-telephony/callback-signature";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeAri } from "./support/fake-ari.js";
import { FakeS3 } from "./support/fake-s3.js";
import { waitFor } from "./support/wait-for.js";

const d = process.env.E2E_DATABASE_URL ? describe : describe.skip;

d("control plane flow", () => {
  let app: INestApplication;
  let pool: Pool;
  let base: string;
  let answerServer: Server;
  let answerBase: string;
  let answerBodies: string[] = [];
  const messageBodies: {
    headers: IncomingHttpHeaders;
    body: string;
  }[] = [];
  let appASecret = "";
  let authA = "";
  let authB = "";
  let accountAId = "";
  let accountBId = "";

  const q = async (text: string, params: unknown[] = []) =>
    (await pool.query(text, params)).rows as any[];
  const ari = new FakeAri();
  const s3 = new FakeS3();
  let recordingDir = "";
  const recordingBodies: { headers: IncomingHttpHeaders; body: string }[] = [];

  const basic = (credentials: string) =>
    `Basic ${Buffer.from(credentials).toString("base64")}`;

  const signup = async (
    name: string,
    email = `${name.toLowerCase().replace(/\s+/g, "-")}@example.test`,
  ) => {
    const r = await fetch(base + "/v1/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email }),
    });
    const text = await r.text();
    return {
      status: r.status,
      body: text ? JSON.parse(text) : undefined,
    };
  };

  const api = async (
    method: string,
    path: string,
    body?: unknown,
    credentials: string | null = authA,
  ) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(credentials ? { Authorization: basic(credentials) } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    return {
      status: r.status,
      body: text ? JSON.parse(text) : undefined,
      headers: r.headers,
    };
  };

  /** Status-only call; keeps negative assertions one line each. */
  const apiStatus = (
    method: string,
    path: string,
    body?: unknown,
    credentials: string | null = authA,
  ) => api(method, path, body, credentials).then((r) => r.status);

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const NUMBER = "+919876543210";
  const NUMBER_2 = "+919876543211";
  const CALLER = "+14155550100";
  let gatewayId: string;
  let appA: string;
  let appB: string;

  beforeAll(async () => {
    await ari.start();
    await s3.start();
    recordingDir = mkdtempSync(join(tmpdir(), "gsm2sip-rec-"));
    ari.recordingDir = recordingDir;
    answerServer = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        if (req.url === "/message") {
          messageBodies.push({ headers: req.headers, body: raw });
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("ok");
          return;
        }
        if (req.url === "/recording") {
          recordingBodies.push({ headers: req.headers, body: raw });
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("ok");
          return;
        }
        answerBodies.push(raw);
        res.writeHead(200, { "Content-Type": "application/xml" });
        // /answer-record exercises the <Record> verb alongside <Stream>.
        const record = req.url?.startsWith("/answer-record")
          ? '<Record recordSession="true" maxLength="30" playBeep="false"/>'
          : "";
        res.end(
          `<Response>${record}<Stream bidirectional="true">wss://127.0.0.1:9/media</Stream></Response>`,
        );
      });
    });
    await new Promise<void>((r) => answerServer.listen(0, "127.0.0.1", r));
    answerBase = `http://127.0.0.1:${(answerServer.address() as AddressInfo).port}`;
    Object.assign(process.env, {
      SIGNUP_ENABLED: "true",
      DATABASE_URL: process.env.E2E_DATABASE_URL,
      ARI_URL: `http://127.0.0.1:${ari.port}`,
      ARI_USER: "u",
      ARI_PASSWORD: "p",
      ARI_APP: "gsm2sip",
      SIP_PUBLIC_HOST: "192.168.1.100",
      ALLOW_INSECURE_WS: "true",
      WS_ALLOWED_HOSTS: "127.0.0.1",
      WS_CREDENTIAL_KEY: "test-credential-key-0123456789abcdef",
      MEDIA_EDGE_TOKEN: "test-edge-token-0123456789",
      ANSWER_URL_TIMEOUT_MS: "1000",
      ASTERISK_RECORDING_DIR: recordingDir,
      S3_BUCKET: "test-recordings",
      S3_REGION: "us-east-1",
      S3_ENDPOINT_URL: s3.url,
      S3_PUBLIC_URL: s3.url,
      S3_ACCESS_KEY: "test",
      S3_SECRET_KEY: "test",
      S3_FORCE_PATH_STYLE: "true",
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
    await app.init();
    await app.listen(0);
    base = (await app.getUrl()).replace("[::1]", "127.0.0.1");
    pool = new Pool({
      connectionString: process.env.E2E_DATABASE_URL,
    });
    await q(
      "TRUNCATE accounts, media_grants, calls, messages, routes, numbers, applications, gateways, recordings, ps_endpoint_id_ips, ps_endpoints, ps_aors, ps_auths, ps_contacts CASCADE",
    );
    const a = await signup("Account A");
    const b = await signup("Account B");
    if (a.status !== 201 || b.status !== 201)
      throw new Error(`signup failed: ${a.status}/${b.status}`);
    accountAId = a.body.id;
    authA = `${a.body.authId}:${a.body.authToken}`;
    appASecret = a.body.callbackSecret;
    accountBId = b.body.id;
    authB = `${b.body.authId}:${b.body.authToken}`;
    await waitFor(() => ari.connected, "ARI websocket");
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await ari.stop();
    await s3.stop();
    if (recordingDir) rmSync(recordingDir, { recursive: true, force: true });
    await new Promise((r) => answerServer?.close(r));
    await pool?.end();
  });

  const last = (m: string, re: RegExp) => ari.find(m, re).at(-1)!;

  // ---------------------------------------------------------------- auth
  it("requires Basic credentials but leaves /health public", async () => {
    expect(await apiStatus("GET", "/v1/gateways", undefined, null)).toBe(401);
    expect(await apiStatus("GET", "/health", undefined, null)).toBe(200);
  });

  it("rejects the legacy X-API-Key header", async () => {
    const r = await fetch(base + "/v1/gateways", {
      headers: { "X-API-Key": "anything" },
    });
    expect(r.status).toBe(401);
  });

  it("signup issues credentials and /me never exposes secrets", async () => {
    expect(authA).toMatch(/^AC[A-Z0-9]+:/);
    const me = await api("GET", "/v1/accounts/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      id: accountAId,
      name: "Account A",
      email: "account-a@example.test",
      status: "active",
    });
    for (const field of [
      "authToken",
      "authTokenHash",
      "callbackSecret",
      "callbackSecretEnc",
    ])
      expect(me.body[field]).toBeUndefined();
  });

  it("requires an email at signup", async () => {
    const r = await fetch(base + "/v1/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "No Email" }),
    });
    expect(r.status).toBe(400);
  });

  it("assigns X-Request-Id, echoes a valid one, and replaces an unsafe one", async () => {
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

    const generated = await api("GET", "/health", undefined, null);
    expect(generated.headers.get("x-request-id")).toMatch(uuid);

    // Middleware runs before the auth guard, so a 401 is traceable too.
    const unauthorized = await api("GET", "/v1/gateways", undefined, null);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("x-request-id")).toMatch(uuid);

    const echoed = await fetch(base + "/v1/gateways", {
      headers: {
        Authorization: basic(authA),
        "X-Request-Id": "req-e2e-123",
      },
    });
    expect(echoed.status).toBe(200);
    expect(echoed.headers.get("x-request-id")).toBe("req-e2e-123");

    const replaced = await fetch(base + "/v1/gateways", {
      headers: { Authorization: basic(authA), "X-Request-Id": "bad id" },
    });
    expect(replaced.headers.get("x-request-id")).toMatch(uuid);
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
        await q(
          `SELECT username,password,password_digest FROM ps_auths WHERE id='1001-auth'`,
        )
      )[0],
    ).toEqual({
      username: "1001",
      password: null,
      password_digest: createHash("md5")
        .update("1001:asterisk:Gate1001PassWord")
        .digest("hex"),
    });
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
      (await q(`SELECT password_digest FROM ps_auths WHERE id='1001-auth'`))[0]
        .password_digest,
    ).toBe(
      createHash("md5")
        .update("1001:asterisk:Gate1001NewPassWord")
        .digest("hex"),
    );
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
      answerUrl: `${answerBase}/answer`,
      messageUrl: `${answerBase}/message`,
      messageMethod: "POST",
    });
    const b = await api("POST", "/v1/applications", {
      name: "support",
      answerUrl: `${answerBase}/answer`,
    });
    expect([a.status, b.status]).toEqual([201, 201]);
    appA = a.body.id;
    appB = b.body.id;
    expect(
      (
        await api("POST", "/v1/applications", {
          name: "bad",
          answerUrl: "sip:x@y",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api("POST", "/v1/applications", {
          name: "no-answer",
        })
      ).status,
    ).toBe(400);

    const gws = await api("GET", "/v1/gateways");
    gatewayId = gws.body.objects[0].id;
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

  it("account B is fully isolated from account A resources", async () => {
    expect(
      (await api("GET", "/v1/accounts/me", undefined, authB)).body.id,
    ).toBe(accountBId);
    for (const path of ["/v1/gateways", "/v1/applications", "/v1/numbers"])
      expect((await api("GET", path, undefined, authB)).body.objects).toEqual(
        [],
      );

    // Direct reads/writes on A's resources look identical to missing ones.
    const numberPath = `/v1/numbers/${encodeURIComponent(NUMBER)}`;
    expect(
      await apiStatus("GET", `/v1/gateways/${gatewayId}`, undefined, authB),
    ).toBe(404);
    expect(
      await apiStatus("GET", `/v1/applications/${appA}`, undefined, authB),
    ).toBe(404);
    expect(await apiStatus("GET", numberPath, undefined, authB)).toBe(404);
    expect(
      await apiStatus("PATCH", numberPath, { enabled: false }, authB),
    ).toBe(404);

    // A's resources cannot be referenced from B's create paths either.
    expect(
      await apiStatus(
        "POST",
        `/v1/applications/${appA}/routes`,
        { msisdn: NUMBER, direction: "outbound" },
        authB,
      ),
    ).toBe(404);
    expect(
      await apiStatus(
        "POST",
        "/v1/numbers",
        { msisdn: "+919876500001", gatewayId },
        authB,
      ),
    ).toBe(400);
    expect(
      await apiStatus(
        "POST",
        "/v1/messages",
        {
          fromNumber: NUMBER,
          toNumber: CALLER,
          text: "x",
          applicationId: appA,
        },
        authB,
      ),
    ).toBe(404);
    expect(
      await apiStatus(
        "POST",
        "/v1/calls",
        {
          fromNumber: NUMBER,
          toNumber: CALLER,
          answerUrl: `${answerBase}/answer`,
        },
        authB,
      ),
    ).toBe(404);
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
      /^WebSocket\/edge\/c\(ulaw\)v\(grant=[0-9a-f-]{36},callId=[^,]+,toNumber=%2B919876543210,fromNumber=%2B14155550100,gateway=PJSIP%2F1001,direction=inbound\)f\(json\)$/,
    );
    expect(orig.query.appArgs).toMatch(/^app-leg,/);
    expect(ari.find("POST", /channels\/gsm-in-1\/ring/)).toHaveLength(1);
    expect(ari.find("POST", /channels\/gsm-in-1\/answer/)).toHaveLength(0); // must NOT answer before the app does

    inboundUuid = orig.query.appArgs.split(",")[1];
    expect(
      (await api("GET", `/v1/calls/${inboundUuid}?status=live`)).body.status,
    ).toBe("ringing");
    // The plain endpoint is the CDR: a live call has none yet.
    expect((await api("GET", `/v1/calls/${inboundUuid}`)).status).toBe(404);
    // `?status=live` on the list returns only active calls.
    expect(
      (await api("GET", "/v1/calls?status=live")).body.objects.map(
        (c: { uuid: string }) => c.uuid,
      ),
    ).toContain(inboundUuid);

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
        (await api("GET", `/v1/calls/${inboundUuid}?status=live`)).body
          .status === "in-progress",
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
    const calls = (await api("GET", "/v1/calls?status=failed")).body.objects;
    expect(calls.some((c: any) => c.hangupSource === "unrouted")).toBe(true);
  });

  it("inbound from an unknown gateway is hung up and never persisted", async () => {
    const before = (await q(`SELECT count(*)::int c FROM calls`))[0].c;
    ari.calls.length = 0;
    ari.emit({
      type: "StasisStart",
      args: ["inbound", NUMBER, CALLER, "PJSIP/9999"],
      channel: { id: "gsm-in-unknown", name: "x", state: "Ring" },
    });
    const del = await waitFor(
      () => ari.find("DELETE", /channels\/gsm-in-unknown/)[0],
      "hangup",
    );
    expect(del.query.reason_code).toBe("21");
    await sleep(100);
    expect((await q(`SELECT count(*)::int c FROM calls`))[0].c).toBe(before);
  });

  it("inbound: a call arriving through another gateway is unrouted (no cross-gateway spoofing)", async () => {
    const other = await api("POST", "/v1/gateways", {
      name: "gsm-2",
      sipUser: "1002",
      sipPassword: "Gate1002PassWord",
    });
    expect(other.status).toBe(201);
    ari.calls.length = 0;
    ari.emit({
      type: "StasisStart",
      args: ["inbound", NUMBER, CALLER, "PJSIP/1002"],
      channel: { id: "gsm-in-spoof", name: "x", state: "Ring" },
    });
    const del = await waitFor(
      () => ari.find("DELETE", /channels\/gsm-in-spoof/)[0],
      "hangup",
    );
    expect(del.query.reason_code).toBe("21");
    expect(ari.find("POST", /^\/channels$/)).toHaveLength(0);
    const rows = (await api("GET", "/v1/calls?status=failed&limit=5")).body
      .objects;
    expect(
      rows.some(
        (c: any) =>
          c.toNumber === NUMBER &&
          c.hangupSource === "unrouted" &&
          c.gatewayId === other.body.id,
      ),
    ).toBe(true);
    expect((await api("DELETE", `/v1/gateways/${other.body.id}`)).status).toBe(
      204,
    );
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
    expect(orig.query.endpoint).toContain("WebSocket/edge/c(ulaw)");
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
        (await api("GET", `/v1/calls/${uuid}`)).body.status === "canceled",
      "canceled",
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
    // finalize hangs up before it closes the row; wait for the terminal status
    // so the next test can reuse the number.
    await waitFor(async () => {
      const rows = (await api("GET", "/v1/calls?status=failed&limit=10")).body
        .objects;
      return rows.some(
        (c: any) => c.toNumber === NUMBER && c.hangupSource === "app",
      );
    }, "refused leg finalized");
    (ari as any).handle = orig;
  });

  // ---------------------------------------------------------------- M3 outbound
  let outUuid: string;
  it("M3: outbound call dials through the chosen number with BOTH X-GSM headers, then bridges the application", async () => {
    ari.calls.length = 0;
    const r = await api("POST", "/v1/calls", {
      fromNumber: NUMBER,
      toNumber: CALLER,
      answerUrl: `${answerBase}/answer`,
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
        (await api("GET", `/v1/calls/${outUuid}?status=live`)).body.status ===
        "ringing",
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
    expect(leg.query.endpoint).toContain("WebSocket/edge/c(ulaw)");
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
    expect(
      (await api("GET", `/v1/calls/${outUuid}?status=live`)).body.status,
    ).toBe("in-progress");
  });

  it("transfer swaps the application leg without dropping the GSM leg", async () => {
    ari.calls.length = 0;
    expect(
      (
        await api("POST", `/v1/calls/${outUuid}`, {
          applicationId: appB,
        })
      ).status,
    ).toBe(200);
    const leg = await waitFor(
      () => ari.find("POST", /^\/channels$/)[0],
      "transfer leg",
    );
    expect(leg.query.endpoint).toContain("WebSocket/edge/c(ulaw)");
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
    await sleep(150);
    const c = (await api("GET", `/v1/calls/${outUuid}?status=live`)).body;
    expect(c.status).toBe("in-progress");
    expect(c.applicationId).toBe(appB);
  });

  // ---------------------------------------------------------------- recording
  let recordingId: string;
  it("records a bridged call: S3 upload, Plivo object, list, stream, callback, delete", async () => {
    ari.calls.length = 0;
    const r = await api("POST", `/v1/calls/${outUuid}/record`, {
      fileFormat: "wav",
      timeLimit: 30,
      callbackUrl: `${answerBase}/recording`,
    });
    expect(r.status).toBe(200);
    expect(r.body.message).toBe("call recording started");
    recordingId = r.body.recording_id;
    expect(r.body.url).toBe(`/v1/recordings/${recordingId}/stream`);

    const started = ari.find("POST", /\/bridges\/[^/]+\/record/)[0];
    expect(started.query).toMatchObject({
      name: recordingId,
      format: "wav",
      maxDurationSeconds: "30",
    });

    // The fake wrote <name>.wav into the shared dir; Asterisk announces completion.
    ari.emit({
      type: "RecordingFinished",
      recording: {
        name: recordingId,
        format: "wav",
        state: "done",
        duration: 1,
      },
    });

    const obj = await waitFor(async () => {
      const res = await api("GET", `/v1/recordings/${recordingId}`);
      return res.status === 200 && res.body.recording_url ? res.body : null;
    }, "recording available");
    expect(obj).toMatchObject({
      recording_id: recordingId,
      call_uuid: outUuid,
      conference_name: null,
      recording_format: "wav",
      recording_type: "normal",
      resource_uri: `/v1/recordings/${recordingId}`,
    });
    expect(Number(obj.recording_duration_ms)).toBeGreaterThanOrEqual(900);
    expect(Number(obj.recording_end_ms)).toBeGreaterThan(
      Number(obj.recording_start_ms),
    );

    const list = await api("GET", `/v1/recordings?call_uuid=${outUuid}`);
    expect(list.status).toBe(200);
    expect(list.body.meta.total_count).toBe(1);
    expect(list.body.objects[0].recording_id).toBe(recordingId);

    // /stream redirects to the presigned S3 URL, which serves the stored WAV.
    const redirect = await fetch(
      `${base}/v1/recordings/${recordingId}/stream`,
      {
        headers: { Authorization: basic(authA) },
        redirect: "manual",
      },
    );
    expect(redirect.status).toBe(302);
    const file = await fetch(redirect.headers.get("location")!);
    expect(file.status).toBe(200);
    expect((await file.arrayBuffer()).byteLength).toBeGreaterThan(44);

    const callback = await waitFor(
      () =>
        recordingBodies.find((b) =>
          b.body.includes(`RecordingID=${recordingId}`),
        ),
      "recording callback",
    );
    expect(
      Object.fromEntries(new URLSearchParams(callback.body)),
    ).toMatchObject({
      CallUUID: outUuid,
      RecordingID: recordingId,
      Event: "Recording",
    });

    expect((await api("DELETE", `/v1/recordings/${recordingId}`)).status).toBe(
      204,
    );
    expect((await api("GET", `/v1/recordings/${recordingId}`)).status).toBe(
      404,
    );
    expect(s3.objects.size).toBe(0);
  });

  it("refuses to record a call that is not bridged", async () => {
    // NUMBER_2 is free again after the busy call; NUMBER still owns the live call.
    const created = await api("POST", "/v1/calls", {
      fromNumber: NUMBER_2,
      toNumber: CALLER,
      answerUrl: `${answerBase}/answer`,
    });
    expect(created.status).toBe(201);
    const uuid = created.body.uuid;
    expect((await api("POST", `/v1/calls/${uuid}/record`, {})).status).toBe(
      409,
    );
    expect((await api("DELETE", `/v1/calls/${uuid}`)).status).toBe(204);
  });

  it("starts a session recording from <Record> in the Answer XML", async () => {
    const app = await api("POST", "/v1/applications", {
      name: "record-xml",
      answerUrl: `${answerBase}/answer-record`,
    });
    expect(app.status).toBe(201);
    expect(
      (
        await api("PATCH", `/v1/numbers/${encodeURIComponent(NUMBER_2)}`, {
          applicationId: app.body.id,
        })
      ).status,
    ).toBe(200);

    ari.calls.length = 0;
    ari.recordRequests.length = 0;
    ari.emit({
      type: "StasisStart",
      args: ["inbound", NUMBER_2, CALLER, "PJSIP/1001"],
      channel: { id: "gsm-xml-1", name: "x", state: "Ring" },
    });
    const orig = await waitFor(
      () => ari.find("POST", /^\/channels$/)[0],
      "app leg originate",
    );
    const inboundId = orig.query.appArgs.split(",")[1];
    ari.emit({
      type: "StasisStart",
      args: ["app-leg", inboundId],
      channel: { id: orig.query.channelId, name: "x", state: "Up" },
    });

    const recorded = await waitFor(
      () => ari.recordRequests.find((r) => r.target.startsWith("bridge:")),
      "bridge recording started from XML",
    );
    expect(recorded.format).toBe("wav");

    ari.emit({
      type: "RecordingFinished",
      recording: {
        name: recorded.name,
        format: "wav",
        state: "done",
        duration: 1,
      },
    });
    const obj = await waitFor(async () => {
      const res = await api("GET", `/v1/recordings/${recorded.name}`);
      return res.body.recording_url ? res.body : null;
    }, "XML recording available");
    expect(obj.call_uuid).toBe(inboundId);

    // Caller hangs up, then clean up the recording and the number binding.
    ari.emit({
      type: "ChannelDestroyed",
      cause: 16,
      cause_txt: "x",
      channel: { id: "gsm-xml-1", name: "x", state: "Up" },
    });
    expect(
      (await api("DELETE", `/v1/recordings/${recorded.name}`)).status,
    ).toBe(204);
    await api("PATCH", `/v1/numbers/${encodeURIComponent(NUMBER_2)}`, {
      applicationId: null,
    });
  });

  it("hangup via API completes the call and tears both legs down", async () => {
    ari.calls.length = 0;
    expect((await api("DELETE", `/v1/calls/${outUuid}`)).status).toBe(204);
    expect((await api("GET", `/v1/calls/${outUuid}`)).body.status).toBe(
      "completed",
    );
    expect(ari.find("DELETE", /^\/channels\//).length).toBeGreaterThanOrEqual(
      2,
    );
    expect((await api("DELETE", `/v1/calls/${outUuid}`)).status).toBe(409);
  });

  it("outbound busy is recorded as busy", async () => {
    ari.calls.length = 0;
    const ok = await api("POST", "/v1/calls", {
      fromNumber: NUMBER_2,
      toNumber: CALLER,
      answerUrl: `${answerBase}/answer`,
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
          answerUrl: `${answerBase}/answer`,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api("POST", "/v1/calls", {
          fromNumber: "+10000000001",
          toNumber: CALLER,
          answerUrl: `${answerBase}/answer`,
        })
      ).status,
    ).toBe(404); // unknown number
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
          { key: "X-SMS-Received", value: "2026-11-24T15:55:06Z" },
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
      createdAt: "2026-11-24T15:55:06.000Z",
    });
    await sleep(150);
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
      applicationId: appA,
    });
    expect(r.status).toBe(202);
    smsId = r.body.uuid;
    // Measured at send time, before any delivery report arrives.
    expect(r.body).toMatchObject({ parts: 1, encoding: "GSM7" });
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
    report("delivered", [
      { key: "X-SMS-Parts", value: "1" },
      { key: "X-SMS-Status", value: "0" },
      { key: "X-SMS-Smsc", value: "+919999999999" },
      { key: "X-SMS-Encoding", value: "GSM7" },
      { key: "X-SMS-At", value: "2026-11-24T15:56:00Z" },
    ]);
    await waitFor(async () => (await status()) === "delivered", "delivered");
    expect((await api("GET", `/v1/messages/${smsId}`)).body).toMatchObject({
      status: "delivered",
      parts: 1,
      encoding: "GSM7",
      smsc: "+919999999999",
      smscStatus: "0",
      reportedAt: "2026-11-24T15:56:00.000Z",
    });
    report("submitted"); // late / retried report must not regress
    await sleep(150);
    expect(await status()).toBe("delivered");
  });

  it("M4: SMS callbacks go to messageUrl for inbound and outbound status with V3 signatures", async () => {
    const find = (uuid: string, event: string) =>
      messageBodies.find((m) => {
        const p = new URLSearchParams(m.body);
        return p.get("MessageUUID") === uuid && p.get("Event") === event;
      });
    const inboundId = "33333333-4444-4555-8666-777777777777";
    ari.emit({
      type: "TextMessageReceived",
      endpoint: { technology: "PJSIP", resource: "1001" },
      message: {
        from: `sip:${CALLER}@x`,
        to: "sip:1001@x",
        body: "callback text",
        variables: [
          { key: "X-SMS-Id", value: inboundId },
          { key: "X-SMS-From", value: CALLER },
          { key: "X-SMS-To", value: NUMBER },
        ],
      },
    });
    const received = await waitFor(
      () => find(inboundId, "message.received"),
      "inbound message callback",
    );
    expect(
      Object.fromEntries(new URLSearchParams(received.body)),
    ).toMatchObject({
      From: CALLER,
      To: NUMBER,
      Text: "callback text",
      Type: "sms",
      Direction: "inbound",
      Status: "received",
    });

    const sent = await api("POST", "/v1/messages", {
      fromNumber: NUMBER,
      toNumber: CALLER,
      text: "status text",
      applicationId: appA,
    });
    expect(sent.status).toBe(202);
    const outboundId = sent.body.uuid;
    const initiated = await waitFor(
      () => find(outboundId, "message.initiated"),
      "outbound queued callback",
    );
    expect(
      Object.fromEntries(new URLSearchParams(initiated.body)),
    ).toMatchObject({ Status: "queued", Units: "1", Direction: "outbound" });
    await waitFor(
      () => find(outboundId, "message.sent"),
      "outbound sent callback",
    );

    ari.emit({
      type: "TextMessageReceived",
      endpoint: { technology: "PJSIP", resource: "1001" },
      message: {
        from: `sip:${NUMBER}@x`,
        to: "sip:1001@x",
        body: "{}",
        variables: [
          { key: "X-SMS-Id", value: outboundId },
          { key: "X-SMS-Event", value: "delivered" },
          { key: "X-SMS-From", value: NUMBER },
          { key: "X-SMS-To", value: CALLER },
        ],
      },
    });
    const delivered = await waitFor(
      () => find(outboundId, "message.delivered"),
      "outbound delivered callback",
    );
    expect(
      Object.fromEntries(new URLSearchParams(delivered.body)),
    ).toMatchObject({ Status: "delivered", Direction: "outbound" });

    const verify = (m: { headers: IncomingHttpHeaders; body: string }) => {
      const nonce = m.headers["x-gsm2sip-signature-v3-nonce"] as string;
      const expected = createHmac("sha256", appASecret)
        .update(
          v3Payload({
            method: "POST",
            url: `${answerBase}/message`,
            params: Object.fromEntries(new URLSearchParams(m.body)),
            secret: appASecret,
            nonce,
          }),
        )
        .digest("base64");
      expect(m.headers["x-gsm2sip-signature-v3"]).toBe(expected);
    };
    for (const m of [received, initiated, delivered]) verify(m);
  });

  it("a queued SMS past the gateway's retention is failed instead of staying queued forever", async () => {
    const staleId = "11111111-1111-4111-8111-111111111111";
    const freshId = "22222222-2222-4222-8222-222222222222";
    await q(
      `INSERT INTO messages (uuid, account_id, direction, from_number, to_number, body, status, created_at, updated_at)
       VALUES ($1, $2, 'outbound', $3, $4, 'stale', 'queued', now() - interval '26 hours', now()),
              ($5, $2, 'outbound', $3, $4, 'fresh', 'queued', now(), now())`,
      [staleId, accountAId, NUMBER, CALLER, freshId],
    );
    const { MessageSweeperService } =
      await import("../src/modules/messages/message-sweeper.service.js");
    await app.get(MessageSweeperService).sweepStaleOutbound();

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
          applicationId: appA,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await api("POST", "/v1/messages", {
          fromNumber: NUMBER,
          toNumber: CALLER,
          text: "x",
        })
      ).status,
    ).toBe(400); // applicationId is required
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

  it("paginates calls and messages with Plivo limit/offset", async () => {
    const firstCall = await api("GET", "/v1/calls?limit=1&offset=0");
    expect(firstCall.status).toBe(200);
    expect(firstCall.body.objects).toHaveLength(1);
    expect(firstCall.body.meta).toMatchObject({ limit: 1, offset: 0 });
    expect(firstCall.body.meta.total_count).toBeGreaterThanOrEqual(2);
    expect(firstCall.body.meta.next).toContain("offset=1");
    const secondCall = await api("GET", "/v1/calls?limit=1&offset=1");
    expect(secondCall.status).toBe(200);
    expect(secondCall.body.objects).toHaveLength(1);
    expect(secondCall.body.objects[0].uuid).not.toBe(
      firstCall.body.objects[0].uuid,
    );

    const firstMessage = await api("GET", "/v1/messages?limit=1&offset=0");
    expect(firstMessage.status).toBe(200);
    expect(firstMessage.body.objects).toHaveLength(1);
    expect(firstMessage.body.meta).toMatchObject({ limit: 1, offset: 0 });
    expect(firstMessage.body.meta.total_count).toBeGreaterThanOrEqual(2);
    const secondMessage = await api("GET", "/v1/messages?limit=1&offset=1");
    expect(secondMessage.status).toBe(200);
    expect(secondMessage.body.objects).toHaveLength(1);
    expect(secondMessage.body.objects[0].uuid).not.toBe(
      firstMessage.body.objects[0].uuid,
    );

    const capped = await api("GET", "/v1/calls?limit=999");
    expect(capped.body.meta.limit).toBe(20);
  });

  it("rotating an account token invalidates the old credential immediately", async () => {
    const old = authB;
    const { body } = await api("POST", "/v1/accounts/me/token", undefined, old);
    expect(body.authToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const authId = old.slice(0, old.indexOf(":"));
    authB = `${authId}:${body.authToken}`;
    expect(await apiStatus("GET", "/v1/accounts/me", undefined, old)).toBe(401);
    expect(await apiStatus("GET", "/v1/accounts/me", undefined, authB)).toBe(
      200,
    );
  });

  it("closing an account rejects its credentials", async () => {
    expect(
      await apiStatus("POST", "/v1/accounts/me/close", undefined, authB),
    ).toBe(200);
    expect(await apiStatus("GET", "/v1/accounts/me", undefined, authB)).toBe(
      401,
    );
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

  it("retention never deletes a live call, even if it is older than the window", async () => {
    const liveId = "44444444-4444-4444-8444-444444444444";
    const doneId = "55555555-5555-4555-8555-555555555555";
    await q(
      `INSERT INTO calls (uuid, account_id, direction, from_number, to_number, status, started_at, ended_at)
       VALUES ($1, $2, 'outbound', $3, $4, 'in-progress', now() - interval '100 days', NULL),
              ($5, $2, 'outbound', $3, $4, 'completed', now() - interval '100 days', now() - interval '100 days')`,
      [liveId, accountAId, NUMBER, CALLER, doneId],
    );
    const { RetentionService } =
      await import("../src/modules/retention/retention.service.js");
    await app.get(RetentionService).purge();
    const rows = await q(
      `SELECT uuid FROM calls WHERE uuid IN ($1, $2) ORDER BY uuid`,
      [liveId, doneId],
    );
    expect(rows.map((r) => r.uuid)).toEqual([liveId]);
  });

  it("drains live calls on shutdown instead of leaving them for the next boot", async () => {
    const created = await api("POST", "/v1/calls", {
      fromNumber: NUMBER,
      toNumber: CALLER,
      answerUrl: `${answerBase}/answer`,
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe("ringing");
    const uuid = created.body.uuid;

    const { CallLifecycleService } =
      await import("../src/modules/calls/call-lifecycle.service.js");
    await app.get(CallLifecycleService).beforeApplicationShutdown("SIGTERM");

    expect((await api("GET", `/v1/calls/${uuid}`)).body).toMatchObject({
      status: "canceled",
      hangupSource: "api",
    });
    // The drain flag also refuses a call that arrives during shutdown.
    expect(
      (
        await api("POST", "/v1/calls", {
          fromNumber: NUMBER,
          toNumber: CALLER,
          answerUrl: `${answerBase}/answer`,
        })
      ).status,
    ).toBe(503);
  });
});
