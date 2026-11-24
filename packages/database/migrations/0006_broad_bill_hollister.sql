ALTER TABLE "applications" ADD COLUMN "ring_url" varchar(500);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "ring_method" varchar(8);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "hangup_url" varchar(500);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "hangup_method" varchar(8);--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_ring_method_check" CHECK ("applications"."ring_method" is null or "applications"."ring_method" in ('POST', 'GET'));--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_hangup_method_check" CHECK ("applications"."hangup_method" is null or "applications"."hangup_method" in ('POST', 'GET'));