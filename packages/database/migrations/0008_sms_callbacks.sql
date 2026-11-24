ALTER TABLE "applications" ADD COLUMN "message_url" varchar(500);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "message_method" varchar(8);--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_message_method_check" CHECK ("applications"."message_method" is null or "applications"."message_method" in ('POST', 'GET'));