CREATE TYPE "public"."memory_suggestion_status" AS ENUM('pending', 'accepted', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."memory_suggestion_target" AS ENUM('memory', 'skill');--> statement-breakpoint
ALTER TYPE "public"."artifact_kind" ADD VALUE 'raw_log';--> statement-breakpoint
ALTER TYPE "public"."artifact_kind" ADD VALUE 'visual_preview';--> statement-breakpoint
ALTER TYPE "public"."artifact_kind" ADD VALUE 'ai_review';--> statement-breakpoint
ALTER TYPE "public"."file_kind" ADD VALUE 'preview_asset';--> statement-breakpoint
CREATE TABLE "memory_suggestions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"bot_id" uuid,
	"source_run_id" uuid NOT NULL,
	"suggested_content" text NOT NULL,
	"target_kind" "memory_suggestion_target" NOT NULL,
	"status" "memory_suggestion_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "files" DROP CONSTRAINT "files_artifact_scope";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "reviewer_bot_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "timings" jsonb;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_source_run_id_runs_id_fk" FOREIGN KEY ("source_run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_suggestions_pending_idx" ON "memory_suggestions" USING btree ("workspace_id","status","id");--> statement-breakpoint
CREATE INDEX "memory_suggestions_source_idx" ON "memory_suggestions" USING btree ("source_run_id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_reviewer_bot_id_bots_id_fk" FOREIGN KEY ("reviewer_bot_id") REFERENCES "public"."bots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_artifact_scope" CHECK (("files"."kind" = 'artifact_blob' AND "files"."run_id" IS NOT NULL AND "files"."artifact_kind" IS NOT NULL) OR ("files"."kind" = 'attachment' AND "files"."run_id" IS NULL AND "files"."artifact_kind" IS NULL) OR ("files"."kind"::text = 'preview_asset' AND "files"."run_id" IS NOT NULL AND "files"."artifact_kind" IS NULL));