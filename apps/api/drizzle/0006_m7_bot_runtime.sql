CREATE TYPE "public"."bot_runtime_mode" AS ENUM('runner_executor', 'cloud_pi');--> statement-breakpoint
CREATE TYPE "public"."cloud_turn_status" AS ENUM('queued', 'running', 'complete', 'failed');--> statement-breakpoint
CREATE TABLE "cloud_turns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reply_id" uuid,
	"bot_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"routine_id" uuid,
	"source" "bot_dispatch_source" NOT NULL,
	"content" text NOT NULL,
	"project_id" uuid,
	"isolated" boolean DEFAULT false NOT NULL,
	"status" "cloud_turn_status" DEFAULT 'queued' NOT NULL,
	"started_at" timestamp with time zone,
	"claim_id" uuid,
	"dispatch_prompt" text,
	"approval_id" uuid,
	"run_id" uuid,
	CONSTRAINT "cloud_turns_reply_id_unique" UNIQUE("reply_id"),
	CONSTRAINT "cloud_turns_approval_id_unique" UNIQUE("approval_id"),
	CONSTRAINT "cloud_turns_run_id_unique" UNIQUE("run_id")
);
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "runtime_mode" "bot_runtime_mode" DEFAULT 'runner_executor' NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "preferred_runner_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "preferred_runner_id" uuid;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_id_messages_id_fk" FOREIGN KEY ("id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_reply_id_messages_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cloud_turns_queue_idx" ON "cloud_turns" USING btree ("status","id");--> statement-breakpoint
CREATE INDEX "cloud_turns_bot_idx" ON "cloud_turns" USING btree ("bot_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "cloud_turns_running_bot_idx" ON "cloud_turns" USING btree ("bot_id") WHERE "cloud_turns"."status" = 'running';--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_preferred_runner_id_runners_id_fk" FOREIGN KEY ("preferred_runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_preferred_runner_id_runners_id_fk" FOREIGN KEY ("preferred_runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;