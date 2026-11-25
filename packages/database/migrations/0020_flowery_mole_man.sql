ALTER TABLE "media_grants" ALTER COLUMN "application_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "fallback_answer_url" varchar(500);--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "fallback_method" varchar(8);--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_fallback_method_check" CHECK ("applications"."fallback_method" is null or "applications"."fallback_method" in ('POST', 'GET'));