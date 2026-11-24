ALTER TABLE "messages" ADD COLUMN "encoding" varchar(16);--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "smsc" varchar(64);--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "smsc_status" varchar(32);--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "reported_at" timestamp with time zone;
