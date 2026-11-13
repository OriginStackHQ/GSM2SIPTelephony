CREATE TABLE IF NOT EXISTS "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"target_type" varchar(16) NOT NULL,
	"target_uri" varchar(500) NOT NULL,
	"webhook_url" varchar(500),
	"extra_headers" varchar(1000),
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_name_key" UNIQUE("name"),
	CONSTRAINT "applications_target_type_check" CHECK ("applications"."target_type" in ('websocket', 'sip'))
);
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "extra_headers" varchar(1000);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "calls" (
	"uuid" uuid PRIMARY KEY NOT NULL,
	"direction" varchar(8) NOT NULL,
	"from_number" varchar(40) NOT NULL,
	"to_number" varchar(40) NOT NULL,
	"sim" varchar(20),
	"gateway_id" uuid,
	"application_id" uuid,
	"status" varchar(16) NOT NULL,
	"hangup_cause" integer,
	"hangup_source" varchar(16),
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "calls_direction_check" CHECK ("calls"."direction" in ('inbound', 'outbound'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gateways" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"sip_user" varchar(40) NOT NULL,
	"sip_password" varchar(128) NOT NULL,
	"host" varchar(255),
	"enabled" boolean DEFAULT true NOT NULL,
	"device_info" jsonb,
	"last_announced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateways_name_key" UNIQUE("name"),
	CONSTRAINT "gateways_sip_user_key" UNIQUE("sip_user")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "messages" (
	"uuid" uuid PRIMARY KEY NOT NULL,
	"direction" varchar(8) NOT NULL,
	"src" varchar(40) NOT NULL,
	"dst" varchar(40) NOT NULL,
	"body" text NOT NULL,
	"status" varchar(16) NOT NULL,
	"parts" integer,
	"error" text,
	"gateway_id" uuid,
	"application_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_direction_check" CHECK ("messages"."direction" in ('inbound', 'outbound'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "numbers" (
	"msisdn" varchar(20) PRIMARY KEY NOT NULL,
	"gateway_id" uuid NOT NULL,
	"application_id" uuid,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "numbers_msisdn_check" CHECK ("numbers"."msisdn" ~ '^\+[1-9][0-9]{6,14}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ps_aors" (
	"id" varchar(255) PRIMARY KEY NOT NULL,
	"contact" varchar(255),
	"default_expiration" integer,
	"maximum_expiration" integer,
	"minimum_expiration" integer,
	"max_contacts" integer,
	"remove_existing" varchar(3),
	"qualify_frequency" integer,
	"qualify_timeout" real,
	"qualify_2xx_only" varchar(5),
	"authenticate_qualify" varchar(3),
	"outbound_proxy" varchar(255),
	"support_path" varchar(3),
	"mailboxes" varchar(80),
	"voicemail_extension" varchar(40)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ps_auths" (
	"id" varchar(255) PRIMARY KEY NOT NULL,
	"auth_type" varchar(16),
	"nonce_lifetime" integer,
	"md5_cred" varchar(32),
	"password" varchar(80),
	"realm" varchar(255),
	"username" varchar(255)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ps_contacts" (
	"id" varchar(255) PRIMARY KEY NOT NULL,
	"uri" varchar(511),
	"expiration_time" bigint,
	"qualify_frequency" integer,
	"outbound_proxy" varchar(255),
	"path" text,
	"user_agent" varchar(255),
	"qualify_timeout" real,
	"qualify_2xx_only" varchar(5),
	"reg_server" varchar(255),
	"authenticate_qualify" varchar(3),
	"via_addr" varchar(40),
	"via_port" integer,
	"call_id" varchar(255),
	"endpoint" varchar(255),
	"prune_on_boot" varchar(3)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ps_endpoint_id_ips" (
	"id" varchar(255) PRIMARY KEY NOT NULL,
	"endpoint" varchar(255),
	"match" varchar(80),
	"srv_lookups" varchar(3),
	"match_header" varchar(255)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ps_endpoints" (
	"id" varchar(255) PRIMARY KEY NOT NULL,
	"transport" varchar(40),
	"aors" varchar(2048),
	"auth" varchar(255),
	"context" varchar(40),
	"message_context" varchar(40),
	"disallow" varchar(200),
	"allow" varchar(200),
	"direct_media" varchar(3),
	"rtp_symmetric" varchar(3),
	"force_rport" varchar(3),
	"rewrite_contact" varchar(3),
	"timers" varchar(3),
	"identify_by" varchar(80),
	"callerid" varchar(40),
	"mailboxes" varchar(80)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "routes" (
	"application_id" uuid NOT NULL,
	"msisdn" varchar(20) NOT NULL,
	"direction" varchar(8) NOT NULL,
	CONSTRAINT "routes_pkey" PRIMARY KEY("application_id","msisdn","direction"),
	CONSTRAINT "routes_direction_check" CHECK ("routes"."direction" in ('inbound', 'outbound', 'both'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "calls" ADD CONSTRAINT "calls_gateway_id_fkey" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "calls" ADD CONSTRAINT "calls_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "messages" ADD CONSTRAINT "messages_gateway_id_fkey" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "messages" ADD CONSTRAINT "messages_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "numbers" ADD CONSTRAINT "numbers_gateway_id_fkey" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "numbers" ADD CONSTRAINT "numbers_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "routes" ADD CONSTRAINT "routes_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "routes" ADD CONSTRAINT "routes_msisdn_fkey" FOREIGN KEY ("msisdn") REFERENCES "public"."numbers"("msisdn") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calls_started_idx" ON "calls" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calls_status_idx" ON "calls" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_created_idx" ON "messages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "numbers_gateway_idx" ON "numbers" USING btree ("gateway_id");
