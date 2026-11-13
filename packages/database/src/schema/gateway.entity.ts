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
    sipPassword: varchar("sip_password", { length: 128 }).notNull(),
    /** Source IP/CIDR Asterisk trusts for this device (ps_endpoint_id_ips.match). */
    host: varchar("host", { length: 255 }),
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
