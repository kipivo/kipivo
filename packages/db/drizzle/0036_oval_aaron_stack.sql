CREATE TYPE "public"."issue_provider" AS ENUM('github', 'linear', 'jira');--> statement-breakpoint
ALTER TYPE "public"."webhook_provider" ADD VALUE 'linear';--> statement-breakpoint
ALTER TYPE "public"."webhook_provider" ADD VALUE 'jira';--> statement-breakpoint
CREATE TABLE "issue_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"trigger_id" uuid NOT NULL,
	"provider" "issue_provider" NOT NULL,
	"external_id" text NOT NULL,
	"external_url" text NOT NULL,
	"external_status" text NOT NULL,
	"task_id" uuid NOT NULL,
	"sync_status" text DEFAULT 'active' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"link_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"phase" text NOT NULL,
	"revision" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "required_labels" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "required_labels" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "runners" ADD COLUMN "labels" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "required_labels" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "issue_transition_revision" uuid;--> statement-breakpoint
ALTER TABLE "webhook_triggers" ADD COLUMN "issue_project_id" uuid;--> statement-breakpoint
ALTER TABLE "webhook_triggers" ADD COLUMN "issue_settings" jsonb;--> statement-breakpoint
ALTER TABLE "webhook_triggers" ADD COLUMN "issue_api_token" text;--> statement-breakpoint
ALTER TABLE "webhook_triggers" ADD COLUMN "issue_revision" uuid;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_trigger_id_webhook_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."webhook_triggers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_outbox" ADD CONSTRAINT "issue_outbox_link_id_issue_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."issue_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_outbox" ADD CONSTRAINT "issue_outbox_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_links_target_idx" ON "issue_links" USING btree ("project_id","provider","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_links_task_idx" ON "issue_links" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_outbox_event_idx" ON "issue_outbox" USING btree ("link_id","run_id","phase");--> statement-breakpoint
CREATE INDEX "issue_outbox_pending_idx" ON "issue_outbox" USING btree ("status","updated_at");--> statement-breakpoint
ALTER TABLE "webhook_triggers" ADD CONSTRAINT "webhook_triggers_issue_project_id_projects_id_fk" FOREIGN KEY ("issue_project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;