CREATE TYPE "public"."run_delivery_mode" AS ENUM('squash', 'keep_branch');--> statement-breakpoint
CREATE TYPE "public"."checkpoint_restore_status" AS ENUM('pending', 'restored', 'failed');--> statement-breakpoint
ALTER TYPE "public"."message_kind" ADD VALUE 'checkpoint_restore';--> statement-breakpoint
ALTER TYPE "public"."run_error_code" ADD VALUE 'checkpoint_invalid' BEFORE 'protocol_incompatible';--> statement-breakpoint
ALTER TYPE "public"."run_error_code" ADD VALUE 'checkpoint_failed' BEFORE 'protocol_incompatible';--> statement-breakpoint
ALTER TYPE "public"."run_status" ADD VALUE 'completed' BEFORE 'rejected';--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "delivery_mode" "run_delivery_mode" DEFAULT 'squash' NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "checkpoint_sha" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "checkpoint_restore_status" "checkpoint_restore_status";--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "checkpoint_restore_branch" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "checkpoint_restore_error" "run_error_code";--> statement-breakpoint
CREATE INDEX "runs_pending_restore_idx" ON "runs" USING btree ("runner_id","dispatch_deadline") WHERE "runs"."checkpoint_restore_status" = 'pending';