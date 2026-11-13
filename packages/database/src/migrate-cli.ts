import { config as loadEnv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createPool } from "./client.js";
import { runMigrations } from "./migrate.js";

for (const candidate of [
  resolve(process.cwd(), ".env"),
  resolve(process.cwd(), "../../.env"),
]) {
  if (existsSync(candidate)) {
    loadEnv({ path: candidate });
    break;
  }
}

const { DATABASE_URL } = process.env;
if (!DATABASE_URL) {
  console.error("database migration failed: DATABASE_URL is required");
  process.exit(1);
}

const pool = createPool({
  connectionString: DATABASE_URL,
  connectionTimeoutMillis: 10_000,
});

try {
  await runMigrations(pool);
  console.log("database migrations applied");
} catch (error) {
  console.error("database migration failed", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
