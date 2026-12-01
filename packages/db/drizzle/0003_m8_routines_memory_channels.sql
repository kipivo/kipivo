CREATE TYPE "public"."memory_scope" AS ENUM('bot', 'workspace');--> statement-breakpoint
CREATE TYPE "public"."routine_mode" AS ENUM('in_chat', 'alongside');--> statement-breakpoint
CREATE TYPE "public"."channel_provider" AS ENUM('telegram');--> statement-breakpoint
CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid,
	"scope" "memory_scope" NOT NULL,
	"content" text NOT NULL,
	"source_message_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_scope_matches_bot" CHECK (("memories"."scope" = 'bot') = ("memories"."bot_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "routines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"name" text NOT NULL,
	"cron" text NOT NULL,
	"timezone" text NOT NULL,
	"prompt" text NOT NULL,
	"mode" "routine_mode" NOT NULL,
	"ends_at" timestamp with time zone,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"instructions" text NOT NULL,
	"created_by_bot_id" uuid
);
--> statement-breakpoint
CREATE TABLE "channel_bindings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"provider" "channel_provider" NOT NULL,
	"chat_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_link_challenges" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"binding_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"text" text NOT NULL,
	"approval_id" uuid,
	"sent_message_id" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_update_receipts" (
	"provider" "channel_provider" NOT NULL,
	"update_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_update_receipts_provider_update_id_pk" PRIMARY KEY("provider","update_id")
);
--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "routine_id" uuid;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_source_message_id_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_created_by_bot_id_bots_id_fk" FOREIGN KEY ("created_by_bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_bindings" ADD CONSTRAINT "channel_bindings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_bindings" ADD CONSTRAINT "channel_bindings_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_link_challenges" ADD CONSTRAINT "channel_link_challenges_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_link_challenges" ADD CONSTRAINT "channel_link_challenges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_link_challenges" ADD CONSTRAINT "channel_link_challenges_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_outbox" ADD CONSTRAINT "channel_outbox_binding_id_channel_bindings_id_fk" FOREIGN KEY ("binding_id") REFERENCES "public"."channel_bindings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_outbox" ADD CONSTRAINT "channel_outbox_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memories_workspace_scope_idx" ON "memories" USING btree ("workspace_id","scope","bot_id","id");--> statement-breakpoint
CREATE INDEX "memories_bot_idx" ON "memories" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "memories_source_idx" ON "memories" USING btree ("source_message_id");--> statement-breakpoint
CREATE INDEX "routines_workspace_idx" ON "routines" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "routines_bot_idx" ON "routines" USING btree ("bot_id","id");--> statement-breakpoint
CREATE INDEX "routines_next_run_idx" ON "routines" USING btree ("next_run_at","id") WHERE "routines"."enabled" and "routines"."deleted_at" is null and "routines"."next_run_at" is not null;--> statement-breakpoint
CREATE INDEX "routines_ends_idx" ON "routines" USING btree ("ends_at","id") WHERE "routines"."enabled" and "routines"."deleted_at" is null and "routines"."next_run_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "skills_workspace_name_idx" ON "skills" USING btree ("workspace_id","name");--> statement-breakpoint
CREATE INDEX "skills_created_by_bot_idx" ON "skills" USING btree ("created_by_bot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_bindings_provider_chat_idx" ON "channel_bindings" USING btree ("provider","chat_id");--> statement-breakpoint
CREATE INDEX "channel_bindings_bot_idx" ON "channel_bindings" USING btree ("bot_id","workspace_id");--> statement-breakpoint
CREATE INDEX "channel_link_challenges_bot_expiry_idx" ON "channel_link_challenges" USING btree ("bot_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_outbox_binding_event_idx" ON "channel_outbox" USING btree ("binding_id","event_key");--> statement-breakpoint
CREATE INDEX "channel_outbox_pending_idx" ON "channel_outbox" USING btree ("created_at","id") WHERE "channel_outbox"."delivered_at" is null;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runs_routine_idx" ON "runs" USING btree ("routine_id");