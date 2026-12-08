CREATE TABLE "recordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"call_uuid" uuid NOT NULL,
	"application_id" uuid,
	"asterisk_name" varchar(255) NOT NULL,
	"file_format" varchar(8) NOT NULL,
	"channel_type" varchar(8) DEFAULT 'mono' NOT NULL,
	"from_number" varchar(40) NOT NULL,
	"to_number" varchar(40) NOT NULL,
	"status" varchar(16) DEFAULT 'recording' NOT NULL,
	"callback_url" varchar(500),
	"callback_method" varchar(8),
	"storage_key" varchar(500),
	"file_size" integer,
	"duration_ms" integer,
	"start_ms" bigint,
	"end_ms" bigint,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recordings_status_check" CHECK ("recordings"."status" in ('recording', 'available', 'failed', 'deleted')),
	CONSTRAINT "recordings_format_check" CHECK ("recordings"."file_format" in ('wav')),
	CONSTRAINT "recordings_channel_type_check" CHECK ("recordings"."channel_type" in ('mono'))
);
--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- No FK to calls on purpose: recordings outlive calls (CDR retention purges
-- calls; the recording row and its S3 object stay until the caller deletes it).
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "recordings_account_created_idx" ON "recordings" USING btree ("account_id","created_at");
--> statement-breakpoint
CREATE INDEX "recordings_call_idx" ON "recordings" USING btree ("call_uuid");
--> statement-breakpoint
CREATE INDEX "recordings_status_idx" ON "recordings" USING btree ("status");
--> statement-breakpoint
CREATE UNIQUE INDEX "recordings_asterisk_name_key" ON "recordings" USING btree ("asterisk_name");
