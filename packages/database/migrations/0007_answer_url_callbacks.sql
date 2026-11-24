ALTER TABLE "applications" RENAME COLUMN "target_uri" TO "answer_url";--> statement-breakpoint
ALTER TABLE "applications" RENAME COLUMN "target_uri_secret" TO "answer_secret";--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "answer_method" varchar(8);--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_answer_method_check" CHECK ("applications"."answer_method" is null or "applications"."answer_method" in ('POST', 'GET'));--> statement-breakpoint
ALTER TABLE "media_grants" ADD COLUMN "status_callback_secret" varchar(256);
