import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export type TargetType = "websocket" | "sip";
export type CallbackMethod = "POST" | "GET";

export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 100 }).notNull(),
    targetType: varchar("target_type", { length: 16 })
      .$type<TargetType>()
      .notNull(),
    /**
     * websocket: the per-application Answer URL (https://). The API requests
     * it with the wire field names and expects a `<Response><Stream>`; the
     * media WebSocket goes to the URL that response returns.
     * sip: the PJSIP dial string (e.g. PJSIP/2000).
     */
    answerUrl: varchar("answer_url", { length: 500 }).notNull(),
    answerMethod: varchar("answer_method", {
      length: 8,
    }).$type<CallbackMethod>(),
    /** Encrypted HMAC secret for every application callback. */
    callbackSecret: varchar("callback_secret", { length: 256 }),
    /** `<Stream>` content type; defaults to 8 kHz μ-law. */
    contentType: varchar("content_type", { length: 64 }),
    bidirectional: boolean("bidirectional").notNull().default(false),
    keepCallAlive: boolean("keep_call_alive").notNull().default(false),
    statusCallbackUrl: varchar("status_callback_url", { length: 500 }),
    statusCallbackMethod: varchar("status_callback_method", {
      length: 8,
    }).$type<CallbackMethod>(),
    /** Called when the call starts ringing. */
    ringUrl: varchar("ring_url", { length: 500 }),
    ringMethod: varchar("ring_method", { length: 8 }).$type<CallbackMethod>(),
    /** Called once the call reaches a terminal state. */
    hangupUrl: varchar("hangup_url", { length: 500 }),
    hangupMethod: varchar("hangup_method", {
      length: 8,
    }).$type<CallbackMethod>(),
    /** Inbound SMS and outbound delivery-status callback. */
    messageUrl: varchar("message_url", { length: 500 }),
    messageMethod: varchar("message_method", {
      length: 8,
    }).$type<CallbackMethod>(),
    webhookUrl: varchar("webhook_url", { length: 500 }),
    /**
     * `key1=value1,key2=value2` headers for the application. Sent to the
     * Answer URL, overridable per call, and delivered to the application as
     * `extra_headers` (the wire uses `;`).
     */
    extraHeaders: varchar("extra_headers", { length: 1000 }),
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
    unique("applications_name_key").on(t.name),
    check(
      "applications_target_type_check",
      sql`${t.targetType} in ('websocket', 'sip')`,
    ),
    check(
      "applications_answer_method_check",
      sql`${t.answerMethod} is null or ${t.answerMethod} in ('POST', 'GET')`,
    ),
    check(
      "applications_status_callback_method_check",
      sql`${t.statusCallbackMethod} is null or ${t.statusCallbackMethod} in ('POST', 'GET')`,
    ),
    check(
      "applications_ring_method_check",
      sql`${t.ringMethod} is null or ${t.ringMethod} in ('POST', 'GET')`,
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
