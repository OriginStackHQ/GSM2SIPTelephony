ALTER TABLE "ps_auths" ALTER COLUMN "md5_cred" SET DATA TYPE varchar(40);--> statement-breakpoint
ALTER TABLE "ps_auths" ADD COLUMN "password_digest" varchar(1024);--> statement-breakpoint
ALTER TABLE "ps_auths" ADD COLUMN "supported_algorithms_uas" varchar(1024);--> statement-breakpoint
ALTER TABLE "ps_auths" ADD COLUMN "supported_algorithms_uac" varchar(1024);