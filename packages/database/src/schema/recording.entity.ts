import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { accounts } from "./account.entity.js";
import { applications } from "./application.entity.js";

/** A recording is being captured, stored, failed, or removed (tombstone). */
export const RECORDING_STATUSES = [
  "recording",
  "available",
  "failed",
  "deleted",
] as const;
export type RecordingStatus = (typeof RECORDING_STATUSES)[number];

/** Stored format. Asterisk records WAV and it is stored as-is. */
export const RECORDING_FORMATS = ["wav"] as const;
export type RecordingFormat = (typeof RECORDING_FORMATS)[number];

/**
 * One recorded call (Plivo-shaped Recording resource). `id` is the public
 * `recording_id` and doubles as the Asterisk recording name, so the ARI
 * `RecordingFinished` event can be matched to the row without a lookup table.
 */
export const recordings = pgTable(
  "recordings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").notNull(),
    /**
     * The call this recording belongs to. Deliberately no FK to `calls`: CDR
     * retention deletes old calls, but recordings outlive calls and are removed
     * only via `DELETE /v1/recordings/{id}` (Plivo semantics).
     */
    callUuid: uuid("call_uuid").notNull(),
    /** Null for outbound calls, which have no application row. */
    applicationId: uuid("application_id"),
    /** Recording name in Asterisk (today the same as `id`). */
    asteriskName: varchar("asterisk_name", { length: 255 }).notNull(),
    /** Format requested by the API (and served once stored). */
    fileFormat: varchar("file_format", { length: 8 })
      .$type<RecordingFormat>()
      .notNull(),
    /** Mono only for now: a mixing bridge yields one mixed stream. */
    channelType: varchar("channel_type", { length: 8 })
      .notNull()
      .default("mono"),
    fromNumber: varchar("from_number", { length: 40 }).notNull(),
    toNumber: varchar("to_number", { length: 40 }).notNull(),
    status: varchar("status", { length: 16 })
      .$type<RecordingStatus>()
      .notNull()
      .default("recording"),
    /** Where the completion callback is sent; null when the caller gave none. */
    callbackUrl: varchar("callback_url", { length: 500 }),
    callbackMethod: varchar("callback_method", { length: 8 }),
    /** S3 object key once uploaded. */
    storageKey: varchar("storage_key", { length: 500 }),
    fileSize: integer("file_size"),
    durationMs: integer("duration_ms"),
    startMs: bigint("start_ms", { mode: "number" }),
    endMs: bigint("end_ms", { mode: "number" }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("recordings_account_created_idx").on(t.accountId, t.createdAt),
    index("recordings_call_idx").on(t.callUuid),
    index("recordings_status_idx").on(t.status),
    uniqueIndex("recordings_asterisk_name_key").on(t.asteriskName),
    check(
      "recordings_status_check",
      sql`${t.status} in ('recording', 'available', 'failed', 'deleted')`,
    ),
    check("recordings_format_check", sql`${t.fileFormat} in ('wav')`),
    check("recordings_channel_type_check", sql`${t.channelType} in ('mono')`),
    foreignKey({
      name: "recordings_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [accounts.id],
    }),
    foreignKey({
      name: "recordings_application_id_fkey",
      columns: [t.applicationId],
      foreignColumns: [applications.id],
    }).onDelete("set null"),
  ],
);

export type Recording = typeof recordings.$inferSelect;
export type NewRecording = typeof recordings.$inferInsert;
