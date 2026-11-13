import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export type TargetType = "websocket" | "sip";

export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 100 }).notNull(),
    targetType: varchar("target_type", { length: 16 })
      .$type<TargetType>()
      .notNull(),
    targetUri: varchar("target_uri", { length: 500 }).notNull(),
    webhookUrl: varchar("webhook_url", { length: 500 }),
    /**
     * Plivo-style `key1=value1,key2=value2` headers for the bot. Delivered to
     * the application leg as the `extra_headers` variable (query parameter on
     * chan_websocket), mirroring Plivo's Start Stream / <Stream> API so the
     * same bot logic keeps working after migrating.
     */
    extraHeaders: varchar("extra_headers", { length: 1000 }),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique("applications_name_key").on(t.name),
    check(
      "applications_target_type_check",
      sql`${t.targetType} in ('websocket', 'sip')`,
    ),
  ],
);

export type Application = typeof applications.$inferSelect;
export type NewApplication = typeof applications.$inferInsert;
