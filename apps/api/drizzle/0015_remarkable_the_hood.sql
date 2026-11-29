CREATE TYPE "public"."settings_approval_mode" AS ENUM('ask', 'auto', 'never');--> statement-breakpoint
CREATE TYPE "public"."settings_thinking_level" AS ENUM('off', 'low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."provider_credential_kind" AS ENUM('openai', 'openai_compatible');--> statement-breakpoint
CREATE TABLE "provider_credentials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"provider" "provider_credential_kind" NOT NULL,
	"label" text NOT NULL,
	"base_url" text,
	"encrypted_api_key" text NOT NULL,
	"key_hint" text NOT NULL,
	"input_cents_per_million" integer NOT NULL,
	"output_cents_per_million" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_ledger" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid,
	"run_id" uuid,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"estimated_microcents" bigint NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_ledger_nonnegative" CHECK ("usage_ledger"."estimated_microcents" >= 0 and "usage_ledger"."input_tokens" >= 0 and "usage_ledger"."output_tokens" >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"credential_id" uuid,
	"default_model" text,
	"default_thinking_level" "settings_thinking_level",
	"default_approval_mode" "settings_approval_mode",
	"daily_spend_limit_cents" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"monthly_spend_limit_cents" integer
);
--> statement-breakpoint
CREATE TABLE "workspace_overrides" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"credential_id" uuid,
	"default_model" text,
	"default_thinking_level" "settings_thinking_level",
	"default_approval_mode" "settings_approval_mode",
	"daily_spend_limit_cents" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "provider_credentials" ADD CONSTRAINT "provider_credentials_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_credential_id_provider_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."provider_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_overrides" ADD CONSTRAINT "workspace_overrides_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_overrides" ADD CONSTRAINT "workspace_overrides_credential_id_provider_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."provider_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "provider_credentials_owner_idx" ON "provider_credentials" USING btree ("owner_id","id");--> statement-breakpoint
CREATE INDEX "usage_ledger_user_recent_idx" ON "usage_ledger" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "usage_ledger_workspace_recent_idx" ON "usage_ledger" USING btree ("workspace_id","created_at");