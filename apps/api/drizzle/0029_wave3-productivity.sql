CREATE TYPE "public"."notification_kind" AS ENUM('approval_pending', 'run_completed', 'run_failed', 'routine_report', 'budget_alert');--> statement-breakpoint
CREATE TYPE "public"."prompt_snippet_scope" AS ENUM('personal', 'workspace');--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"kind" "notification_kind" NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"target_path" text NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prompt_snippets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"template" text NOT NULL,
	"scope" "prompt_snippet_scope" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_export_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"secret_hash" text NOT NULL,
	"confirmation_hash" text NOT NULL,
	"approved_by" uuid,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "snoozed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "only_notify_on_change" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "default_model" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "default_approval_mode" "approval_mode";--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "quiet_hours_start" text;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "quiet_hours_end" text;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "quiet_timezone" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_snippets" ADD CONSTRAINT "prompt_snippets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_snippets" ADD CONSTRAINT "prompt_snippets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_export_grants" ADD CONSTRAINT "workspace_export_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_export_grants" ADD CONSTRAINT "workspace_export_grants_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_user_workspace_idx" ON "notifications" USING btree ("user_id","workspace_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_event_idx" ON "notifications" USING btree ("user_id","workspace_id","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_snippets_personal_slug_idx" ON "prompt_snippets" USING btree ("workspace_id","user_id","slug") WHERE "prompt_snippets"."scope" = 'personal';--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_snippets_workspace_slug_idx" ON "prompt_snippets" USING btree ("workspace_id","slug") WHERE "prompt_snippets"."scope" = 'workspace';--> statement-breakpoint
CREATE INDEX "workspace_export_grants_expiry_idx" ON "workspace_export_grants" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "messages_content_trgm_idx" ON "messages" USING gin ("content" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "messages_content_fts_idx" ON "messages" USING gin (to_tsvector('simple'::regconfig, coalesce("content", '')));--> statement-breakpoint
CREATE INDEX "tasks_title_trgm_idx" ON "tasks" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tasks_title_fts_idx" ON "tasks" USING gin (to_tsvector('simple'::regconfig, coalesce("title", '')));--> statement-breakpoint
CREATE INDEX "tasks_prompt_trgm_idx" ON "tasks" USING gin ("prompt" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tasks_prompt_fts_idx" ON "tasks" USING gin (to_tsvector('simple'::regconfig, coalesce("prompt", '')));--> statement-breakpoint
CREATE INDEX "memories_content_trgm_idx" ON "memories" USING gin ("content" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "memories_content_fts_idx" ON "memories" USING gin (to_tsvector('simple'::regconfig, coalesce("content", '')));--> statement-breakpoint
CREATE INDEX "runs_summary_trgm_idx" ON "runs" USING gin ("summary" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "runs_summary_fts_idx" ON "runs" USING gin (to_tsvector('simple'::regconfig, coalesce("summary", '')));