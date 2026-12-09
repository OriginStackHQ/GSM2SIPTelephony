ALTER TABLE "messages" ADD COLUMN "message_url" varchar(500);--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "message_method" varchar(8);--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_message_method_check" CHECK ("messages"."message_method" is null or "messages"."message_method" in ('POST', 'GET'));
