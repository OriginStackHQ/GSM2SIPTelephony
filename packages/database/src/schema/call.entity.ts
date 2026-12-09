import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { accounts } from "./account.entity.js";
import { applications } from "./application.entity.js";
import { gateways } from "./gateway.entity.js";

/** Runtime list + derived type, so controllers can validate the query value. */
export const CALL_DIRECTIONS = ["inbound", "outbound"] as const;
export type CallDirection = (typeof CALL_DIRECTIONS)[number];

/** Every status a call can hold, in lifecycle order (single source of truth). */
export const CALL_STATUSES = [
  "queued",
  "ringing",
  "in-progress",
  "completed",
  "busy",
  "no-answer",
  "failed",
  "canceled",
] as const;

export type CallStatus = (typeof CALL_STATUSES)[number];

export const calls = pgTable(
  "calls",
  {
    uuid: uuid("uuid").primaryKey(),
    accountId: uuid("account_id").notNull(),
    direction: varchar("direction", { length: 8 })
      .$type<CallDirection>()
      .notNull(),
    fromNumber: varchar("from_number", { length: 40 }).notNull(),
    toNumber: varchar("to_number", { length: 40 }).notNull(),
    number: varchar("number", { length: 20 }),
    gatewayId: uuid("gateway_id"),
    applicationId: uuid("application_id"),
    status: varchar("status", { length: 16 }).$type<CallStatus>().notNull(),
    hangupCause: integer("hangup_cause"),
    hangupSource: varchar("hangup_source", { length: 16 }),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    index("calls_started_idx").on(t.startedAt),
    index("calls_status_idx").on(t.status),
    index("calls_account_started_idx").on(t.accountId, t.startedAt),
    // A number carries one call at a time; terminal rows are excluded so completed calls can accumulate.
    uniqueIndex("calls_one_live_per_number")
      .on(t.number)
      .where(sql`${t.status} in ('queued', 'ringing', 'in-progress')`),
    check(
      "calls_direction_check",
      sql`${t.direction} in ('inbound', 'outbound')`,
    ),
    foreignKey({
      name: "calls_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [accounts.id],
    }),
    foreignKey({
      name: "calls_gateway_id_fkey",
      columns: [t.gatewayId],
      foreignColumns: [gateways.id],
    }).onDelete("set null"),
    foreignKey({
      name: "calls_application_id_fkey",
      columns: [t.applicationId],
      foreignColumns: [applications.id],
    }).onDelete("set null"),
  ],
);

export type Call = typeof calls.$inferSelect;
export type NewCall = typeof calls.$inferInsert;
