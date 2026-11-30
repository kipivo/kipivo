CREATE TYPE "public"."approval_source" AS ENUM('run', 'terminal_hook');--> statement-breakpoint
ALTER TYPE "public"."approval_status" ADD VALUE 'resolved_locally';--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "source" "approval_source" DEFAULT 'run' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "terminal_runner_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "terminal_meta" jsonb;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "terminal_concurrent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "terminal_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runners" ADD COLUMN "away" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "executor_profile" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_terminal_runner_id_runners_id_fk" FOREIGN KEY ("terminal_runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_terminal_request_idx" ON "approvals" USING btree ("terminal_runner_id","request_id");