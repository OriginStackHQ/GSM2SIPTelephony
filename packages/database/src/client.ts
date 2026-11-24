import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { join } from "node:path";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema/index.js";

export type Database = NodePgDatabase<typeof schema>;
/** The handle `db.transaction()` hands its callback. */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DbPool = Pool;

export function createPool(
  config: PoolConfig,
  onError: (err: Error) => void = (err) =>
    console.error("postgres pool error:", err.message),
): Pool {
  const pool = new Pool(config);
  // An idle client error (e.g. Postgres restarts) is emitted on the pool; with
  // no listener Node treats it as an unhandled 'error' event and exits.
  pool.on("error", onError);
  return pool;
}

export function createDb(pool: Pool): Database {
  return drizzle(pool, { schema });
}

/** Absolute path to the migrations folder shipped next to `dist/`. */
export const migrationsFolder = join(import.meta.dirname, "..", "migrations");
