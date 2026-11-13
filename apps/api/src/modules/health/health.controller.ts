import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { sql } from "drizzle-orm";
import { Public } from "../../common/decorators/public.decorator.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { AriClient } from "../ari/ari.client.js";
import { AriEventsService } from "../ari/ari-events.service.js";

@Public()
@SkipThrottle()
@Controller("health")
export class HealthController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly ari: AriClient,
    private readonly events: AriEventsService,
  ) {}

  @Get()
  async check() {
    const up = (p: Promise<unknown>) =>
      p.then(
        () => true,
        () => false,
      );
    const [db, ari] = await Promise.all([
      up(this.db.execute(sql`SELECT 1`)),
      up(this.ari.ping()),
    ]);
    const body = {
      status: db && ari && this.events.connected ? "ok" : "degraded",
      db,
      ari,
      ariEvents: this.events.connected,
    };
    if (!db || !ari || !this.events.connected)
      throw new ServiceUnavailableException(body);
    return body;
  }
}
