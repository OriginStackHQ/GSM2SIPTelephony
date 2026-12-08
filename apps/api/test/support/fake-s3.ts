import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Minimal path-style S3 stand-in: PUT/GET/DELETE on `/<bucket>/<key>` with
 * in-memory objects. Requests are signed by the AWS SDK but the fake does not
 * check the signature, so the real S3 client code path is exercised.
 */
export class FakeS3 {
  readonly objects = new Map<string, Buffer>();
  private server!: Server;
  url = "";

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    // The SDK and fetch keep connections alive; close them so close() resolves.
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "", "http://s3");
    // Path style: the first segment is the bucket.
    const key = decodeURIComponent(url.pathname.split("/").slice(2).join("/"));

    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      this.objects.set(key, Buffer.concat(chunks));
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === "GET") {
      const body = this.objects.get(key);
      if (!body) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": body.length,
      });
      res.end(body);
      return;
    }
    if (req.method === "DELETE") {
      this.objects.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  }
}
