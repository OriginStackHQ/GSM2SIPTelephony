import { createServer } from "http";
import { timingSafeEqual } from "crypto";
import type { IncomingMessage } from "http";
import type { Duplex } from "stream";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { config } from "./config.js";
import { log } from "./log.js";
import { RelayRegistry } from "./registry.js";
import { Relay } from "./relay.js";
import { cacheGrant, cachedGrant, forgetGrant, redeem } from "./grants.js";
import { assertSafeTargetUrl } from "./safe-target.js";

function authorized(req: IncomingMessage): boolean {
  const expected = Buffer.from(
    `Basic ${Buffer.from(`${config.edgeUser}:${config.edgePassword}`).toString("base64")}`,
  );
  const given = Buffer.from(String(req.headers.authorization ?? ""));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function createEdgeServer() {
  // Keyed by grant id: a transfer reuses the call id with a new grant and must
  // get its own relay, not reattach to the previous application's leg.
  const active = new RelayRegistry<Relay>();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: config.maxMessageBytes,
  });

  async function handleConnection(ws: WebSocket, req: IncomingMessage) {
    const url = new URL(req.url ?? "", "http://edge");
    const grantId = url.searchParams.get("grant");
    const callId = url.searchParams.get("callId");
    if (!grantId || !callId) {
      ws.close(1008, "grant and callId are required");
      return;
    }
    const early: { data: RawData; isBinary: boolean }[] = [];
    const bufferEarly = (data: RawData, isBinary: boolean) =>
      early.push({ data, isBinary });
    ws.on("message", bufferEarly);

    let grant = cachedGrant(grantId);
    if (!grant) {
      try {
        grant = await redeem(grantId, callId);
        cacheGrant(grantId, grant);
      } catch (e) {
        log(`grant ${grantId} rejected: ${(e as Error).message}`);
        ws.close(1011, "grant rejected");
        return;
      }
    }
    if (grant.callId !== callId) {
      ws.close(1008, "call mismatch");
      return;
    }
    ws.off("message", bufferEarly);

    // Reattach only when the SAME grant reconnects (Asterisk keepCallAlive).
    // A new grant for the same call is a transfer: it gets a fresh relay.
    const existing = active.get(grantId);
    if (existing?.canReattach()) {
      log(`reattaching asterisk for call ${callId} (grant ${grantId})`);
      existing.attachAsterisk(ws, early);
      return;
    }
    if (existing) {
      existing.dispose();
      active.delete(grantId, existing);
    }

    try {
      await assertSafeTargetUrl(
        grant.uri,
        config.allowedHosts,
        config.allowInsecureWs,
      );
    } catch (e) {
      log(`grant ${grantId} target rejected: ${(e as Error).message}`);
      ws.close(1011, "target rejected");
      return;
    }

    let relay: Relay;
    relay = new Relay(
      ws,
      grant,
      url.searchParams,
      () => {
        active.delete(grantId, relay);
        forgetGrant(grantId, grant);
        log(`relay closed for call ${callId} (grant ${grantId})`);
      },
      early,
    );
    active.set(grantId, relay);
  }

  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", active: active.size }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "", "http://edge");
    if (url.pathname !== "/media" || !authorized(req)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      void handleConnection(ws, req);
    });
  });

  const shutdown = () => {
    for (const relay of active.values()) relay.dispose();
    wss.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };

  return { server, shutdown };
}
