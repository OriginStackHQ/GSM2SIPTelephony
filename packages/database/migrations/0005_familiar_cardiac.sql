CREATE TABLE "media_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_uuid" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"route" varchar(16) DEFAULT 'edge' NOT NULL,
	"uri" varchar(500) NOT NULL,
	"username" varchar(128),
	"password" varchar(256),
	"tls_verify" boolean DEFAULT true NOT NULL,
	"ca_file" varchar(500),
	"extra_headers" varchar(1000),
	"content_type" varchar(64),
	"codec" varchar(16) NOT NULL,
	"bidirectional" boolean DEFAULT false NOT NULL,
	"keep_call_alive" boolean DEFAULT false NOT NULL,
	"status_callback_url" varchar(500),
	"status_callback_method" varchar(8),
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_grants_route_check" CHECK ("media_grants"."route" in ('edge')),
	CONSTRAINT "media_grants_codec_check" CHECK ("media_grants"."codec" in ('ulaw', 'slin16'))
);
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "target_uri_secret" varchar(256);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "ws_username" varchar(128);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "ws_password" varchar(256);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "ws_tls_verify" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "ws_ca_file" varchar(500);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "content_type" varchar(64);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "bidirectional" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "keep_call_alive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "status_callback_url" varchar(500);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "status_callback_method" varchar(8);--> statement-breakpoint
ALTER TABLE "media_grants" ADD CONSTRAINT "media_grants_call_uuid_fkey" FOREIGN KEY ("call_uuid") REFERENCES "public"."calls"("uuid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_grants" ADD CONSTRAINT "media_grants_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_grants_call_idx" ON "media_grants" USING btree ("call_uuid");--> statement-breakpoint
CREATE INDEX "media_grants_expires_idx" ON "media_grants" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_status_callback_method_check" CHECK ("applications"."status_callback_method" is null or "applications"."status_callback_method" in ('POST', 'GET'));--> statement-breakpoint
-- The old websocket route stored a websocket_client.conf section name; the edge
-- cannot resolve those, so require an operator to supply an Answer URL (or
-- convert the application to SIP) before re-enabling.
UPDATE "applications" SET "enabled" = false
 WHERE "target_type" = 'websocket' AND "target_uri" ~ '^[A-Za-z0-9_-]+$';