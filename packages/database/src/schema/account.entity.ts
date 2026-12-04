import { sql } from "drizzle-orm";
import {
  check,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

/** Every status an account can hold. */
export const ACCOUNT_STATUSES = ["active", "suspended", "closed"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/**
 * A tenant. The public credential is `auth_id` (HTTP Basic username) and one
 * `auth_token` whose SHA-256 hash is stored here. Callbacks are signed with a
 * per-account secret, encrypted with `WS_CREDENTIAL_KEY`.
 */
export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Public username, e.g. `AC` + 30 Crockford base32 characters. */
    authId: varchar("auth_id", { length: 32 }).notNull(),
    /** Lowercase hex SHA-256 of the auth token; the token is never stored. */
    authTokenHash: varchar("auth_token_hash", { length: 64 }).notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    email: varchar("email", { length: 254 }).notNull(),
    status: varchar("status", { length: 16 })
      .$type<AccountStatus>()
      .notNull()
      .default("active"),
    /** AES-256-GCM (`secret-box`) ciphertext of the callback signing secret. */
    callbackSecretEnc: varchar("callback_secret_enc", {
      length: 255,
    }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("accounts_auth_id_key").on(t.authId),
    uniqueIndex("accounts_email_key").on(sql`lower(${t.email})`),
    check(
      "accounts_status_check",
      sql`${t.status} in ('active', 'suspended', 'closed')`,
    ),
  ],
);

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
