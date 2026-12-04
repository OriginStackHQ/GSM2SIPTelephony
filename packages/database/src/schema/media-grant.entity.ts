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
import { accounts } from "./account.entity.js";
import { applications } from "./application.entity.js";
import { calls } from "./call.entity.js";

/**
 * Call-scoped, opaque handle the Asterisk `[edge]` connection redeems for the
 * resolved media URL. The dial string carries only the id; credentials and the
 * URL live here and are returned once, to the edge, with `MEDIA_EDGE_TOKEN`.
 */
export const mediaGrants = pgTable(
  "media_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").notNull(),
    callUuid: uuid("call_uuid").notNull(),
    /** Null for outbound calls, which have no application row. */
    applicationId: uuid("application_id"),
    route: varchar("route", { length: 16 }).notNull().default("edge"),
    uri: varchar("uri", { length: 500 }).notNull(),
    /** Internal `key1=value1,key2=value2` form. */
    extraHeaders: varchar("extra_headers", { length: 1000 }),
    contentType: varchar("content_type", { length: 64 }),
    codec: varchar("codec", { length: 16 }).notNull(),
    bidirectional: boolean("bidirectional").notNull().default(false),
    keepCallAlive: boolean("keep_call_alive").notNull().default(false),
    statusCallbackUrl: varchar("status_callback_url", { length: 500 }),
    statusCallbackMethod: varchar("status_callback_method", { length: 8 }),
    /** Encrypted account callback secret for stream status events. */
    statusCallbackSecret: varchar("status_callback_secret", { length: 256 }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("media_grants_call_idx").on(t.callUuid),
    index("media_grants_expires_idx").on(t.expiresAt),
    index("media_grants_account_idx").on(t.accountId),
    check("media_grants_route_check", sql`${t.route} in ('edge')`),
    check("media_grants_codec_check", sql`${t.codec} in ('ulaw')`),
    foreignKey({
      name: "media_grants_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [accounts.id],
    }),
    foreignKey({
      name: "media_grants_call_uuid_fkey",
      columns: [t.callUuid],
      foreignColumns: [calls.uuid],
    }).onDelete("cascade"),
    foreignKey({
      name: "media_grants_application_id_fkey",
      columns: [t.applicationId],
      foreignColumns: [applications.id],
    }).onDelete("cascade"),
  ],
);

export type MediaGrant = typeof mediaGrants.$inferSelect;
export type NewMediaGrant = typeof mediaGrants.$inferInsert;
