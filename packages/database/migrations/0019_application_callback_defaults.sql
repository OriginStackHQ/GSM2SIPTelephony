ALTER TABLE "applications" DROP COLUMN "ring_url";
ALTER TABLE "applications" DROP COLUMN "ring_method";
UPDATE "applications" SET "hangup_url" = "answer_url" WHERE "hangup_url" IS NULL;
