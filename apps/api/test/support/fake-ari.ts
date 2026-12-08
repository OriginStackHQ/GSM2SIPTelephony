import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { AddressInfo } from "net";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { makeWav } from "./wav.js";

export interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  body: any;
}

interface AriChannelState {
  id: string;
  name: string;
  state: string;
  creationtime: string;
}

interface AriBridgeState {
  id: string;
  bridge_type: string;
  bridge_class: string;
  creator: string;
  name: string;
  technology: string;
  creationtime: string;
  channels: string[];
}

/**
 * Minimal stand-in for Asterisk ARI. Mirrors the real contract — Basic auth on
 * every request (401), 400 for missing originate params, 404 for unknown
 * channels/bridges/routes, and Asterisk-shaped response bodies — so the e2e
 * suite exercises the same behavior as the real Asterisk.
 */
export class FakeAri {
  readonly calls: Recorded[] = [];
  user = "u";
  pass = "p";
  private server!: Server;
  private wss!: WebSocketServer;
  private clients = new Set<WebSocket>();
  private channels = new Map<string, AriChannelState>();
  private bridges = new Map<string, AriBridgeState>();
  private channelSeq = 0;
  private bridgeSeq = 0;
  port = 0;
  /** When set, a record request writes `<name>.wav` here, like real Asterisk. */
  recordingDir?: string;
  readonly recordRequests: {
    target: string;
    name: string;
    format: string;
  }[] = [];

  async start() {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.wss = new WebSocketServer({
      server: this.server,
      path: "/ari/events",
    });
    this.wss.on("connection", (ws, req) => {
      const url = new URL(req.url ?? "", "http://x");
      if (url.searchParams.get("api_key") !== `${this.user}:${this.pass}`) {
        ws.close(4401, "Unauthorized");
        return;
      }
      this.clients.add(ws);
      ws.on("close", () => this.clients.delete(ws));
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop() {
    for (const c of this.clients) c.terminate();
    this.wss.close();
    await new Promise((r) => this.server.close(r));
  }

  get connected() {
    return this.clients.size > 0;
  }

  emit(ev: Record<string, unknown>) {
    // Channels seen in events exist in the fake, like real Asterisk: answer/ring/hangup on them works.
    const ch = ev.channel as
      { id?: string; name?: string; state?: string } | undefined;
    if (ch?.id) {
      const known = this.channels.get(ch.id);
      this.channels.set(ch.id, {
        id: ch.id,
        name: ch.name ?? known?.name ?? ch.id,
        state: ch.state ?? known?.state ?? "Down",
        creationtime: known?.creationtime ?? new Date().toISOString(),
      });
    }
    const msg = JSON.stringify({
      application: "gsm2sip",
      timestamp: new Date().toISOString(),
      ...ev,
    });
    for (const c of this.clients) c.send(msg);
  }

  find(method: string, pathRe: RegExp) {
    return this.calls.filter((c) => c.method === method && pathRe.test(c.path));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, "http://x");
    const path = url.pathname.replace(/^\/ari/, "");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const rec: Recorded = {
      method: req.method!,
      path,
      query: Object.fromEntries(url.searchParams),
      body: raw ? JSON.parse(raw) : undefined,
    };
    this.calls.push(rec);

    const json = (code: number, body?: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const notFound = (what: string) =>
      json(404, { message: `${what} not found` });
    const q = rec.query;
    const m = rec.method;

    if (
      req.headers.authorization !==
      "Basic " + Buffer.from(`${this.user}:${this.pass}`).toString("base64")
    ) {
      return json(401, { message: "Authentication required" });
    }

    // ---- channels ------------------------------------------------------
    if (m === "POST" && path === "/channels") {
      if (!q.endpoint || !q.app)
        return json(400, { message: "endpoint and app are required" });
      const id = q.channelId || `ch-${++this.channelSeq}`;
      const channel = {
        id,
        name: `${q.endpoint}-${id}`,
        state: "Down",
        creationtime: new Date().toISOString(),
      };
      this.channels.set(id, channel);
      return json(200, channel);
    }

    const getChannel = m === "GET" ? /^\/channels\/([^/]+)$/.exec(path) : null;
    if (getChannel) {
      const ch = this.channels.get(getChannel[1]);
      if (!ch) return notFound("Channel");
      return json(200, ch);
    }

    const action =
      m === "POST"
        ? /^\/channels\/([^/]+)\/(answer|ring|dial|continue|hold)$/.exec(path)
        : null;
    if (action) {
      const ch = this.channels.get(action[1]);
      if (!ch) return notFound("Channel");
      if (action[2] === "answer") ch.state = "Up";
      if (action[2] === "ring") ch.state = "Ringing";
      return json(204);
    }

    const del = m === "DELETE" ? /^\/channels\/([^/]+)$/.exec(path) : null;
    if (del) {
      if (!this.channels.has(del[1])) return notFound("Channel");
      this.channels.delete(del[1]);
      return json(204);
    }

    // ---- recording -------------------------------------------------------
    const record =
      m === "POST"
        ? /^\/(bridges|channels)\/([^/]+)\/record$/.exec(path)
        : null;
    if (record) {
      const name = q.name;
      const format = q.format;
      if (!name || !format)
        return json(400, { message: "name and format are required" });
      const target = `${record[1] === "bridges" ? "bridge" : "channel"}:${record[2]}`;
      this.recordRequests.push({ target, name, format });
      if (this.recordingDir)
        writeFileSync(join(this.recordingDir, `${name}.wav`), makeWav(1));
      return json(200, {
        name,
        format,
        state: "recording",
        target_uri: target,
      });
    }
    const stopLive =
      m === "POST" ? /^\/recordings\/live\/([^/]+)\/stop$/.exec(path) : null;
    if (stopLive) return json(204);

    // ---- bridges ---------------------------------------------------------
    if (m === "POST" && path === "/bridges") {
      const bridge = {
        id: `br-${++this.bridgeSeq}`,
        bridge_type: q.type ?? "mixing",
        bridge_class: q.type === "holding" ? "holding_bridge" : "mixing_bridge",
        creator: "gsm2sip",
        name: q.name ?? "",
        technology: "simple_bridge",
        creationtime: new Date().toISOString(),
        channels: [] as string[],
      };
      this.bridges.set(bridge.id, bridge);
      return json(200, bridge);
    }

    const br = /^\/bridges\/([^/]+)(?:\/(\w+))?$/.exec(path);
    if (br && (m === "POST" || m === "DELETE")) {
      const bridge = this.bridges.get(br[1]);
      if (!bridge) return notFound("Bridge");
      if (m === "DELETE" && !br[2]) {
        this.bridges.delete(bridge.id);
        return json(204);
      }
      if (m === "POST" && br[2] === "addChannel") {
        for (const id of (q.channel ?? "").split(","))
          if (id && !bridge.channels.includes(id)) bridge.channels.push(id);
        return json(204);
      }
      if (m === "POST" && br[2] === "removeChannel") {
        bridge.channels = bridge.channels.filter((id) => id !== q.channel);
        return json(204);
      }
    }

    // ---- applications ----------------------------------------------------
    if (m === "POST" && /^\/applications\/[^/]+\/subscription$/.test(path)) {
      return json(200, {
        name: path.split("/")[2],
        event_sources: [q.eventSource].filter(Boolean),
      });
    }

    // ---- endpoints / messaging --------------------------------------------
    if (m === "PUT" && path === "/endpoints/sendMessage") {
      if (!q.to || !q.from)
        return json(400, { message: "to and from are required" });
      return json(202, {
        from: q.from,
        to: q.to,
        body: q.body ?? "",
        variables: rec.body?.variables,
      });
    }
    const ep =
      m === "GET" ? /^\/endpoints\/([^/]+)\/([^/]+)$/.exec(path) : null;
    if (ep) {
      return json(200, {
        technology: ep[1],
        resource: decodeURIComponent(ep[2]),
        state: "online",
        channel_ids: [],
      });
    }

    // ---- asterisk --------------------------------------------------------
    if (m === "GET" && path === "/asterisk/info") {
      return json(200, {
        name: "gsm2sip-fake-asterisk",
        version: "22.10.1",
        startup_time: new Date().toISOString(),
      });
    }
    if (m === "PUT" && /^\/asterisk\/modules\/[^/]+$/.test(path)) {
      return json(204);
    }

    return notFound("Resource");
  }
}
