ALTER TABLE "applications" DROP CONSTRAINT "applications_target_type_check";--> statement-breakpoint
ALTER TABLE "applications" DROP CONSTRAINT "applications_status_callback_method_check";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "target_type";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "callback_secret";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "content_type";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "bidirectional";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "keep_call_alive";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "status_callback_url";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "status_callback_method";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "extra_headers";