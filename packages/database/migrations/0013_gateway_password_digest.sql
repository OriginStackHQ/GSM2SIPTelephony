ALTER TABLE "gateways" RENAME COLUMN "sip_password" TO "sip_password_digest";--> statement-breakpoint
-- Existing rows held the plaintext password; convert them to the HA1 digest.
UPDATE "gateways"
SET "sip_password_digest" = md5("sip_user" || ':asterisk:' || "sip_password_digest");
