CREATE TYPE "public"."sandbox_provider" AS ENUM('docker');--> statement-breakpoint
CREATE TYPE "public"."sandbox_scope" AS ENUM('team', 'private');--> statement-breakpoint
CREATE TYPE "public"."sandbox_state" AS ENUM('suspended', 'starting', 'running', 'failed');--> statement-breakpoint
CREATE TABLE "sandbox_computers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid,
	"runner_id" uuid NOT NULL,
	"scope" "sandbox_scope" NOT NULL,
	"name" text NOT NULL,
	"provider" "sandbox_provider" DEFAULT 'docker' NOT NULL,
	"state" "sandbox_state" DEFAULT 'suspended' NOT NULL,
	"last_active_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sandbox_computers_runner_id_unique" UNIQUE("runner_id"),
	CONSTRAINT "sandbox_scope_bot_check" CHECK (("sandbox_computers"."scope" = 'private') = ("sandbox_computers"."bot_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "sandbox_computer_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "sandbox_computer_id" uuid;--> statement-breakpoint
ALTER TABLE "sandbox_computers" ADD CONSTRAINT "sandbox_computers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_computers" ADD CONSTRAINT "sandbox_computers_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_computers" ADD CONSTRAINT "sandbox_computers_runner_id_runners_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sandbox_team_workspace_idx" ON "sandbox_computers" USING btree ("workspace_id") WHERE "sandbox_computers"."scope" = 'team';--> statement-breakpoint
CREATE UNIQUE INDEX "sandbox_private_bot_idx" ON "sandbox_computers" USING btree ("bot_id") WHERE "sandbox_computers"."scope" = 'private';--> statement-breakpoint
CREATE INDEX "sandbox_workspace_idx" ON "sandbox_computers" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "sandbox_idle_idx" ON "sandbox_computers" USING btree ("last_active_at","id") WHERE "sandbox_computers"."state" = 'running';--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_sandbox_computer_id_sandbox_computers_id_fk" FOREIGN KEY ("sandbox_computer_id") REFERENCES "public"."sandbox_computers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_sandbox_computer_id_sandbox_computers_id_fk" FOREIGN KEY ("sandbox_computer_id") REFERENCES "public"."sandbox_computers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_active_takeover_idx" ON "approvals" USING btree ("run_id") WHERE "approvals"."kind" = 'human_takeover' and "approvals"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "runs_sandbox_status_idx" ON "runs" USING btree ("sandbox_computer_id","status");