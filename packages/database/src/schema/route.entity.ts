import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  pgTable,
  primaryKey,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { accounts } from "./account.entity.js";
import { applications } from "./application.entity.js";
import { numbers } from "./number.entity.js";

export type RouteDirection = "inbound" | "outbound" | "both";

/** Authorization: application X may use number Y for direction Z. */
export const routes = pgTable(
  "routes",
  {
    applicationId: uuid("application_id").notNull(),
    accountId: uuid("account_id").notNull(),
    msisdn: varchar("msisdn", { length: 20 }).notNull(),
    direction: varchar("direction", { length: 8 })
      .$type<RouteDirection>()
      .notNull(),
  },
  (t) => [
    primaryKey({
      name: "routes_pkey",
      columns: [t.applicationId, t.msisdn, t.direction],
    }),
    check(
      "routes_direction_check",
      sql`${t.direction} in ('inbound', 'outbound', 'both')`,
    ),
    foreignKey({
      name: "routes_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [accounts.id],
    }),
    foreignKey({
      name: "routes_application_id_fkey",
      columns: [t.applicationId],
      foreignColumns: [applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "routes_msisdn_fkey",
      columns: [t.msisdn],
      foreignColumns: [numbers.msisdn],
    }).onDelete("cascade"),
  ],
);

export type Route = typeof routes.$inferSelect;
export type NewRoute = typeof routes.$inferInsert;
