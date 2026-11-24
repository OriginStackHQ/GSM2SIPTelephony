import {
  boolean,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const gateways = pgTable(
  "gateways",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 100 }).notNull(),
    sipUser: varchar("sip_user", { length: 40 }).notNull(),
    /** HA1 digest (MD5(username:realm:password)); the plaintext is never stored. */
    sipPasswordDigest: varchar("sip_password_digest", {
      length: 128,
    }).notNull(),
    enabled: boolean("enabled").notNull().default(true),
    deviceInfo: jsonb("device_info").$type<Record<string, unknown>>(),
    lastAnnouncedAt: timestamp("last_announced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique("gateways_name_key").on(t.name),
    unique("gateways_sip_user_key").on(t.sipUser),
  ],
);

export type Gateway = typeof gateways.$inferSelect;
export type NewGateway = typeof gateways.$inferInsert;
