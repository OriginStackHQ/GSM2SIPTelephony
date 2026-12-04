import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { accounts } from "./account.entity.js";

export type CallbackMethod = "POST" | "GET";

/**
 * A voice application. Inbound calls on a number bound to
 * this application fetch `answerUrl` (or `fallbackAnswerUrl` when the primary
 * is unreachable or returns invalid XML) and expect a `<Response><Stream>`
 * document. `hangupUrl` is notified when the call ends.
 */
export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    /** Requested when an inbound call reaches a number bound to this app. */
    answerUrl: varchar("answer_url", { length: 500 }).notNull(),
    answerMethod: varchar("answer_method", {
      length: 8,
    }).$type<CallbackMethod>(),
    /** Requested when `answerUrl` is unreachable or returns invalid XML. */
    fallbackAnswerUrl: varchar("fallback_answer_url", { length: 500 }),
    fallbackMethod: varchar("fallback_method", {
      length: 8,
    }).$type<CallbackMethod>(),
    /** Notified once the call reaches a terminal state. Defaults to answerUrl. */
    hangupUrl: varchar("hangup_url", { length: 500 }),
    hangupMethod: varchar("hangup_method", {
      length: 8,
    }).$type<CallbackMethod>(),
    /** Inbound SMS and outbound delivery-status callback. */
    messageUrl: varchar("message_url", { length: 500 }),
    messageMethod: varchar("message_method", {
      length: 8,
    }).$type<CallbackMethod>(),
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
    uniqueIndex("applications_account_name_key").on(t.accountId, t.name),
    uniqueIndex("applications_id_account_key").on(t.id, t.accountId),
    foreignKey({
      name: "applications_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [accounts.id],
    }),
    check(
      "applications_answer_method_check",
      sql`${t.answerMethod} is null or ${t.answerMethod} in ('POST', 'GET')`,
    ),
    check(
      "applications_fallback_method_check",
      sql`${t.fallbackMethod} is null or ${t.fallbackMethod} in ('POST', 'GET')`,
    ),
    check(
      "applications_hangup_method_check",
      sql`${t.hangupMethod} is null or ${t.hangupMethod} in ('POST', 'GET')`,
    ),
    check(
      "applications_message_method_check",
      sql`${t.messageMethod} is null or ${t.messageMethod} in ('POST', 'GET')`,
    ),
  ],
);

export type Application = typeof applications.$inferSelect;
export type NewApplication = typeof applications.$inferInsert;
