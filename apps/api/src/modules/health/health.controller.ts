import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { sql } from "drizzle-orm";
import { Public } from "../../common/decorators/public.decorator.js";
import { AppConfig } from "../../config/configuration.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { AriClient } from "../ari/ari.client.js";
import { AriEventsService } from "../ari/ari-events.service.js";

@ApiTags("health")
@Public()
@SkipThrottle()
@Controller("health")
export class HealthController {
  private readonly edgeHealthUrl: string;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly ari: AriClient,
    private readonly events: AriEventsService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.edgeHealthUrl = config.getOrThrow("mediaEdge.healthUrl", {
      infer: true,
    });
  }

  @Get()
  async check() {
    const up = (p: Promise<unknown>) =>
      p.then(
        () => true,
        () => false,
      );
    const [db, ari, edge] = await Promise.all([
      up(this.db.execute(sql`SELECT 1`)),
      up(this.ari.ping()),
      this.edgeHealth(),
    ]);

    const body = {
      status: db && ari && this.events.connected && edge.ok ? "ok" : "degraded",
      db,
      ari,
      ariEvents: this.events.connected,
      edge: edge.ok,
      edgeActive: edge.active,
    };
    if (body.status !== "ok") throw new ServiceUnavailableException(body);
    return body;
  }

  /** The edge is optional (SIP-only deployments); an empty URL skips the check. */
  private async edgeHealth(): Promise<{ ok: boolean; active?: number }> {
    if (!this.edgeHealthUrl) return { ok: true };
    try {
      const res = await fetch(this.edgeHealthUrl, {
        signal: AbortSignal.timeout(2_000),
      });
      if (!res.ok) return { ok: false };
      const body = (await res.json()) as { status?: string; active?: number };
      return { ok: body.status === "ok", active: body.active };
    } catch {
      return { ok: false };
    }
  }
}
