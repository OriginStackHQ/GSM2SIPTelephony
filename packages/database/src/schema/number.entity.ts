import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { accounts } from "./account.entity.js";
import { applications } from "./application.entity.js";
import { gateways } from "./gateway.entity.js";

export const numbers = pgTable(
  "numbers",
  {
    msisdn: varchar("msisdn", { length: 20 }).primaryKey(),
    accountId: uuid("account_id").notNull(),
    gatewayId: uuid("gateway_id").notNull(),
    applicationId: uuid("application_id"),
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
    index("numbers_gateway_idx").on(t.gatewayId),
    index("numbers_account_idx").on(t.accountId),
    uniqueIndex("numbers_msisdn_account_key").on(t.msisdn, t.accountId),
    check("numbers_msisdn_check", sql`${t.msisdn} ~ '^\\+[1-9][0-9]{6,14}$'`),
    foreignKey({
      name: "numbers_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [accounts.id],
    }),
    foreignKey({
      name: "numbers_gateway_id_fkey",
      columns: [t.gatewayId],
      foreignColumns: [gateways.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "numbers_application_id_fkey",
      columns: [t.applicationId],
      foreignColumns: [applications.id],
    }).onDelete("set null"),
  ],
);

export type NumberEntity = typeof numbers.$inferSelect;
export type NewNumber = typeof numbers.$inferInsert;
