CREATE TYPE "public"."merge_strategy" AS ENUM('squash', 'rebase', 'merge');--> statement-breakpoint
CREATE TYPE "public"."run_review_side" AS ENUM('old', 'new');--> statement-breakpoint
ALTER TYPE "public"."message_kind" ADD VALUE 'subagent_result';--> statement-breakpoint
ALTER TYPE "public"."cloud_turn_status" ADD VALUE 'cancelled';--> statement-breakpoint
ALTER TYPE "public"."run_error_code" ADD VALUE 'merge_strategy_unsupported' BEFORE 'protocol_incompatible';--> statement-breakpoint
CREATE TABLE "run_review_comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"file_path" text NOT NULL,
	"line_start" integer NOT NULL,
	"line_end" integer NOT NULL,
	"side" "run_review_side" NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_review_comments_line_range" CHECK ("run_review_comments"."line_start" > 0 and "run_review_comments"."line_end" >= "run_review_comments"."line_start")
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "executor" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD COLUMN "dispatch_allowed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "merge_strategy" "merge_strategy" DEFAULT 'squash' NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "parent_message_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "subagent_label" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "conflict_resolution" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "merge_strategy" "merge_strategy" DEFAULT 'squash' NOT NULL;--> statement-breakpoint
ALTER TABLE "run_review_comments" ADD CONSTRAINT "run_review_comments_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_review_comments" ADD CONSTRAINT "run_review_comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_review_comments_run_idx" ON "run_review_comments" USING btree ("run_id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_parent_message_id_messages_id_fk" FOREIGN KEY ("parent_message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runs_parent_message_idx" ON "runs" USING btree ("parent_message_id");