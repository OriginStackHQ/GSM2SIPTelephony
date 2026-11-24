ALTER TABLE "applications" DROP COLUMN "ws_username";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "ws_password";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "ws_tls_verify";--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "ws_ca_file";--> statement-breakpoint
ALTER TABLE "media_grants" DROP COLUMN "username";--> statement-breakpoint
ALTER TABLE "media_grants" DROP COLUMN "password";--> statement-breakpoint
ALTER TABLE "media_grants" DROP COLUMN "tls_verify";--> statement-breakpoint
ALTER TABLE "media_grants" DROP COLUMN "ca_file";