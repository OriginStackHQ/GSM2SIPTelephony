import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { applications } from "./application.entity.js";
import { gateways } from "./gateway.entity.js";

export const numbers = pgTable(
  "numbers",
  {
    msisdn: varchar("msisdn", { length: 20 }).primaryKey(),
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
    check("numbers_msisdn_check", sql`${t.msisdn} ~ '^\\+[1-9][0-9]{6,14}$'`),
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
