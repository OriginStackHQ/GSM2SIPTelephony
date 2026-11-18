ALTER TABLE "calls" RENAME COLUMN "sim" TO "number";--> statement-breakpoint
ALTER INDEX "calls_one_live_per_sim" RENAME TO "calls_one_live_per_number";
