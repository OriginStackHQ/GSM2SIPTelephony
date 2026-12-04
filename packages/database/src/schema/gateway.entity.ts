import {
  boolean,
  foreignKey,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { accounts } from "./account.entity.js";

export const gateways = pgTable(
  "gateways",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").notNull(),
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
    uniqueIndex("gateways_account_name_key").on(t.accountId, t.name),
    uniqueIndex("gateways_id_account_key").on(t.id, t.accountId),
    unique("gateways_sip_user_key").on(t.sipUser),
    foreignKey({
      name: "gateways_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [accounts.id],
    }),
  ],
);

export type Gateway = typeof gateways.$inferSelect;
export type NewGateway = typeof gateways.$inferInsert;
