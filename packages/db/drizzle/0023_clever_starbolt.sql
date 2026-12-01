CREATE TYPE "public"."run_flow_mode" AS ENUM('run', 'analyze_then_do', 'wait_for_go');--> statement-breakpoint
CREATE TYPE "public"."run_input_kind" AS ENUM('steer', 'queue');--> statement-breakpoint
ALTER TYPE "public"."approval_kind" ADD VALUE 'agent_question';--> statement-breakpoint
ALTER TYPE "public"."approval_kind" ADD VALUE 'plan_review';--> statement-breakpoint
CREATE TABLE "run_inputs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"kind" "run_input_kind" NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"received_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "approvals" ALTER COLUMN "bot_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "answers" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "flow_mode" "run_flow_mode" DEFAULT 'run' NOT NULL;--> statement-breakpoint
ALTER TABLE "run_inputs" ADD CONSTRAINT "run_inputs_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_inputs" ADD CONSTRAINT "run_inputs_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_inputs_run_idx" ON "run_inputs" USING btree ("run_id","id");