import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { applications } from "./application.entity.js";
import { gateways } from "./gateway.entity.js";

export type MessageDirection = "inbound" | "outbound";
/** outbound: queued -> submitted -> delivered | undelivered | failed. inbound: received. */
export type MessageStatus =
  "queued" | "submitted" | "delivered" | "undelivered" | "failed" | "received";

export const messages = pgTable(
  "messages",
  {
    uuid: uuid("uuid").primaryKey(),
    direction: varchar("direction", { length: 8 })
      .$type<MessageDirection>()
      .notNull(),
    fromNumber: varchar("from_number", { length: 40 }).notNull(),
    toNumber: varchar("to_number", { length: 40 }).notNull(),
    body: text("body").notNull(),
    status: varchar("status", { length: 16 }).$type<MessageStatus>().notNull(),
    parts: integer("parts"),
    error: text("error"),
    gatewayId: uuid("gateway_id"),
    applicationId: uuid("application_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("messages_created_idx").on(t.createdAt),
    check(
      "messages_direction_check",
      sql`${t.direction} in ('inbound', 'outbound')`,
    ),
    foreignKey({
      name: "messages_gateway_id_fkey",
      columns: [t.gatewayId],
      foreignColumns: [gateways.id],
    }).onDelete("set null"),
    foreignKey({
      name: "messages_application_id_fkey",
      columns: [t.applicationId],
      foreignColumns: [applications.id],
    }).onDelete("set null"),
  ],
);

export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
