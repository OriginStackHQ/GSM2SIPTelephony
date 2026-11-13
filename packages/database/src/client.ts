import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { join } from "node:path";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema/index.js";

export type Database = NodePgDatabase<typeof schema>;
export type DbPool = Pool;

export function createPool(config: PoolConfig): Pool {
  return new Pool(config);
}

export function createDb(pool: Pool): Database {
  return drizzle(pool, { schema });
}

/** Absolute path to the migrations folder shipped next to `dist/`. */
export const migrationsFolder = join(import.meta.dirname, "..", "migrations");
