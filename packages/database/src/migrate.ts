import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { DbPool } from "./client.js";
import { migrationsFolder } from "./client.js";
import * as schema from "./schema/index.js";

const LOCK_KEYS = ["gsm2sip", "migrations"];

/**
 * Brings the database up to date. The initial migration is idempotent
 * (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`), so it is safe to
 * run against a fresh database as well as one created before migrations
 * existed, and safe to re-run after a partial failure.
 *
 * A Postgres advisory lock serializes concurrent runs (multiple migrator
 * replicas, or `db-migrate` racing a restart). The lock and the migrations run
 * on the same dedicated pool connection, so a second migrator actually waits
 * instead of racing on another connection. The lock is released automatically
 * if the connection drops.
 */
export async function runMigrations(
  pool: DbPool,
  folder = migrationsFolder,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext($1), hashtext($2))", [
      ...LOCK_KEYS,
    ]);
    await migrate(drizzle(client, { schema }), {
      migrationsFolder: folder,
    });
  } finally {
    await client
      .query("select pg_advisory_unlock(hashtext($1), hashtext($2))", [
        ...LOCK_KEYS,
      ])
      .catch(() => undefined);
    client.release();
  }
}
