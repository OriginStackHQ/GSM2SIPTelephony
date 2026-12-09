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
import { accounts } from "./account.entity.js";
import { applications, type CallbackMethod } from "./application.entity.js";
import { gateways } from "./gateway.entity.js";

/** Runtime list + derived type, so controllers can validate the query value. */
export const MESSAGE_DIRECTIONS = ["inbound", "outbound"] as const;
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number];
/** outbound: queued -> submitted -> delivered | undelivered | failed. inbound: received. */
export type MessageStatus =
  "queued" | "submitted" | "delivered" | "undelivered" | "failed" | "received";
/** On-air encoding reported by the gateway (`X-SMS-Encoding`). */
export type MessageEncoding = "GSM7" | "UCS2" | "8BIT" | "UNKNOWN";

export const messages = pgTable(
  "messages",
  {
    uuid: uuid("uuid").primaryKey(),
    accountId: uuid("account_id").notNull(),
    direction: varchar("direction", { length: 8 })
      .$type<MessageDirection>()
      .notNull(),
    fromNumber: varchar("from_number", { length: 40 }).notNull(),
    toNumber: varchar("to_number", { length: 40 }).notNull(),
    body: text("body").notNull(),
    status: varchar("status", { length: 16 }).$type<MessageStatus>().notNull(),
    parts: integer("parts"),
    encoding: varchar("encoding", { length: 16 }).$type<MessageEncoding>(),
    /** Service centre that handled the message (`X-SMS-Smsc`). */
    smsc: varchar("smsc", { length: 64 }),
    /** Raw SMSC status value from the delivery report (`X-SMS-Status`). */
    smscStatus: varchar("smsc_status", { length: 32 }),
    /** When the gateway generated the report (`X-SMS-At`). */
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    error: text("error"),
    gatewayId: uuid("gateway_id"),
    applicationId: uuid("application_id"),
    /** Per-message callback override; null falls back to the application's `messageUrl`. */
    messageUrl: varchar("message_url", { length: 500 }),
    messageMethod: varchar("message_method", {
      length: 8,
    }).$type<CallbackMethod>(),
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
    index("messages_account_created_idx").on(t.accountId, t.createdAt),
    foreignKey({
      name: "messages_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [accounts.id],
    }),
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
    check(
      "messages_message_method_check",
      sql`${t.messageMethod} is null or ${t.messageMethod} in ('POST', 'GET')`,
    ),
  ],
);

export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
