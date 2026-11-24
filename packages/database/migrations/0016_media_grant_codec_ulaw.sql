UPDATE "media_grants" SET "codec" = 'ulaw' WHERE "codec" = 'slin16';--> statement-breakpoint
ALTER TABLE "media_grants" DROP CONSTRAINT "media_grants_codec_check";--> statement-breakpoint
ALTER TABLE "media_grants" ADD CONSTRAINT "media_grants_codec_check" CHECK ("codec" in ('ulaw'));
