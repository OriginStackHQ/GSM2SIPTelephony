import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { createDb, createPool, type DbPool } from "@gsm2sip-telephony/database";
import { AppConfig } from "../config/configuration.js";

export type { Database } from "@gsm2sip-telephony/database";

export const DRIZZLE_DB = Symbol("DRIZZLE_DB");
const PG_POOL = Symbol("PG_POOL");

/** Injects the shared Drizzle client (same shape as `@nestjs/drizzle`). */
export const InjectDrizzle = () => Inject(DRIZZLE_DB);

class PoolCloser implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: DbPool) {}

  async onApplicationShutdown() {
    await this.pool.end();
  }
}

/**
 * Registers the shared Postgres connection used by the control plane. The
 * control-owned and PJSIP Realtime (`ps_*`) tables, client and migrations all
 * live in `@gsm2sip-telephony/database`; writes to tables Asterisk owns (such
 * as `ps_contacts`) still use raw SQL because Asterisk rewrites them.
 *
 * Migrations are applied by the one-shot `db-migrate` service before the API
 * starts; this module only verifies that the schema is migrated and then opens
 * the shared client. The control plane never runs DDL itself.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => {
        const { url } = config.getOrThrow<AppConfig["db"]>("db");
        const logger = new Logger("PgPool");
        return createPool({ connectionString: url }, (err) =>
          logger.error(err.message),
        );
      },
    },
    {
      provide: DRIZZLE_DB,
      inject: [PG_POOL],
      useFactory: async (pool: DbPool) => {
        const migrated = await pool
          .query("select 1 from drizzle.__drizzle_migrations limit 1")
          .then(
            (r) => r.rows.length > 0,
            () => false,
          );
        if (!migrated) {
          throw new Error(
            "database schema is not migrated; run `pnpm db:migrate` (compose: the db-migrate service) before starting the API",
          );
        }
        return createDb(pool);
      },
    },
    PoolCloser,
  ],
  exports: [DRIZZLE_DB],
})
export class DatabaseModule {}
