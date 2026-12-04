CREATE TABLE IF NOT EXISTS "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auth_id" varchar(32) NOT NULL,
	"auth_token_hash" varchar(64) NOT NULL,
	"name" varchar(100) NOT NULL,
	"email" varchar(254) NOT NULL,
	"status" varchar(16) DEFAULT 'active' NOT NULL,
	"callback_secret_enc" varchar(255) NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_status_check" CHECK ("status" in ('active', 'suspended', 'closed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "accounts_auth_id_key" ON "accounts" USING btree ("auth_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "accounts_email_key" ON "accounts" USING btree (lower("email"));
--> statement-breakpoint
-- This migration assumes a clean/truncated database: clear tenant data first so
-- the new NOT NULL owner columns can be added.
TRUNCATE TABLE "media_grants", "calls", "messages", "routes", "numbers", "applications", "gateways" CASCADE;
--> statement-breakpoint
ALTER TABLE "gateways" ADD COLUMN "account_id" uuid NOT NULL;
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "account_id" uuid NOT NULL;
--> statement-breakpoint
ALTER TABLE "numbers" ADD COLUMN "account_id" uuid NOT NULL;
--> statement-breakpoint
ALTER TABLE "routes" ADD COLUMN "account_id" uuid NOT NULL;
--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "account_id" uuid NOT NULL;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "account_id" uuid NOT NULL;
--> statement-breakpoint
ALTER TABLE "media_grants" ADD COLUMN "account_id" uuid NOT NULL;
--> statement-breakpoint
-- Global name uniqueness becomes per-account. sipUser/msisdn stay global.
ALTER TABLE "gateways" DROP CONSTRAINT IF EXISTS "gateways_name_key";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gateways_account_name_key" ON "gateways" USING btree ("account_id", "name");
--> statement-breakpoint
ALTER TABLE "applications" DROP CONSTRAINT IF EXISTS "applications_name_key";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "applications_account_name_key" ON "applications" USING btree ("account_id", "name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "numbers_account_idx" ON "numbers" USING btree ("account_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calls_account_started_idx" ON "calls" USING btree ("account_id", "started_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_account_created_idx" ON "messages" USING btree ("account_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_grants_account_idx" ON "media_grants" USING btree ("account_id");
--> statement-breakpoint
ALTER TABLE "gateways" ADD CONSTRAINT "gateways_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "numbers" ADD CONSTRAINT "numbers_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "routes" ADD CONSTRAINT "routes_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "media_grants" ADD CONSTRAINT "media_grants_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Defense-in-depth: helper unique keys so composite FKs are valid.
CREATE UNIQUE INDEX IF NOT EXISTS "gateways_id_account_key" ON "gateways" USING btree ("id", "account_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "applications_id_account_key" ON "applications" USING btree ("id", "account_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "numbers_msisdn_account_key" ON "numbers" USING btree ("msisdn", "account_id");
--> statement-breakpoint
-- A number's gateway and application must be in the same account.
ALTER TABLE "numbers" ADD CONSTRAINT "numbers_gateway_account_fkey" FOREIGN KEY ("gateway_id", "account_id") REFERENCES "public"."gateways"("id", "account_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "numbers" ADD CONSTRAINT "numbers_application_account_fkey" FOREIGN KEY ("application_id", "account_id") REFERENCES "public"."applications"("id", "account_id") ON DELETE set null ("application_id") ON UPDATE no action;
--> statement-breakpoint
-- Routes cannot cross accounts.
ALTER TABLE "routes" ADD CONSTRAINT "routes_application_account_fkey" FOREIGN KEY ("application_id", "account_id") REFERENCES "public"."applications"("id", "account_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "routes" ADD CONSTRAINT "routes_number_account_fkey" FOREIGN KEY ("msisdn", "account_id") REFERENCES "public"."numbers"("msisdn", "account_id") ON DELETE cascade ON UPDATE no action;
