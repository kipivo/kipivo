CREATE TYPE "public"."billing_plan_code" AS ENUM('free', 'pro', 'team');--> statement-breakpoint
CREATE TYPE "public"."billing_source" AS ENUM('byok', 'hosted');--> statement-breakpoint
CREATE TYPE "public"."billing_state" AS ENUM('active', 'past_due', 'canceled', 'trialing');--> statement-breakpoint
CREATE TYPE "public"."credit_kind" AS ENUM('monthly', 'timed', 'top_up');--> statement-breakpoint
ALTER TYPE "public"."sandbox_provider" ADD VALUE 'fly';--> statement-breakpoint
CREATE TABLE "sandbox_billing_leases" (
	"computer_id" uuid PRIMARY KEY NOT NULL,
	"reservation_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sandbox_removals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"runner_id" uuid NOT NULL,
	"provider" "sandbox_provider" NOT NULL,
	"retry_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_configuration" (
	"enabled" boolean PRIMARY KEY NOT NULL,
	CONSTRAINT "billing_configuration_singleton" CHECK ("billing_configuration"."enabled")
);
--> statement-breakpoint
CREATE TABLE "billing_events" (
	"stripe_event_id" text PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_plans" (
	"code" "billing_plan_code" PRIMARY KEY NOT NULL,
	"max_bots" integer NOT NULL,
	"max_concurrent_runs" integer NOT NULL,
	"monthly_microcents" bigint NOT NULL,
	"max_file_bytes" bigint NOT NULL,
	"sandbox_minutes" integer NOT NULL,
	"retention_days" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_buckets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "credit_kind" NOT NULL,
	"source" text NOT NULL,
	"granted" bigint NOT NULL,
	"available" bigint NOT NULL,
	"refunded" bigint DEFAULT 0 NOT NULL,
	"refund_debt" bigint DEFAULT 0 NOT NULL,
	"purchase_amount" bigint,
	"currency" text,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_buckets_source_key" UNIQUE("kind","source"),
	CONSTRAINT "credit_buckets_bounds" CHECK ("credit_buckets"."available" >= 0 and "credit_buckets"."refunded" >= 0 and "credit_buckets"."refund_debt" >= 0 and "credit_buckets"."available" + "credit_buckets"."refunded" <= "credit_buckets"."granted"),
	CONSTRAINT "credit_buckets_expiry" CHECK (("credit_buckets"."expires_at" is null) = ("credit_buckets"."kind" = 'top_up'))
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"bucket_id" uuid NOT NULL,
	"reservation_id" uuid,
	"kind" text NOT NULL,
	"delta" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_reservations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"allocations" jsonb NOT NULL,
	"charged" bigint,
	"expires_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "model_pricing" (
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"input_cents_per_million" integer NOT NULL,
	"output_cents_per_million" integer NOT NULL,
	"cache_read_cents_per_million" integer NOT NULL,
	"cache_write_cents_per_million" integer NOT NULL,
	"reasoning_cents_per_million" integer NOT NULL,
	CONSTRAINT "model_pricing_provider_model_effective_from_pk" PRIMARY KEY("provider","model","effective_from"),
	CONSTRAINT "model_pricing_nonnegative" CHECK (least("model_pricing"."input_cents_per_million", "model_pricing"."output_cents_per_million", "model_pricing"."cache_read_cents_per_million", "model_pricing"."cache_write_cents_per_million", "model_pricing"."reasoning_cents_per_million") >= 0)
);
--> statement-breakpoint
CREATE TABLE "stripe_refunds" (
	"payment_id" text PRIMARY KEY NOT NULL,
	"currency" text NOT NULL,
	"amount" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"plan_code" "billing_plan_code" NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"stripe_subscription_id" text,
	"status" "billing_state" DEFAULT 'trialing' NOT NULL,
	"current_period_start" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"grace_ends_at" timestamp with time zone,
	"last_event_at" timestamp with time zone,
	CONSTRAINT "subscriptions_workspace_id_unique" UNIQUE("workspace_id"),
	CONSTRAINT "subscriptions_stripe_customer_id_unique" UNIQUE("stripe_customer_id"),
	CONSTRAINT "subscriptions_stripe_subscription_id_unique" UNIQUE("stripe_subscription_id")
);
--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD COLUMN "cache_read_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD COLUMN "cache_write_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD COLUMN "reasoning_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD COLUMN "billing_source" "billing_source" DEFAULT 'byok' NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD COLUMN "sandbox_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD COLUMN "storage_bytes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sandbox_billing_leases" ADD CONSTRAINT "sandbox_billing_leases_computer_id_sandbox_computers_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."sandbox_computers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_buckets" ADD CONSTRAINT "credit_buckets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_bucket_id_credit_buckets_id_fk" FOREIGN KEY ("bucket_id") REFERENCES "public"."credit_buckets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_reservation_id_credit_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."credit_reservations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_code_billing_plans_code_fk" FOREIGN KEY ("plan_code") REFERENCES "public"."billing_plans"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sandbox_billing_leases_expiry_idx" ON "sandbox_billing_leases" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sandbox_removals_due_idx" ON "sandbox_removals" USING btree ("provider","retry_at");--> statement-breakpoint
CREATE INDEX "credit_buckets_workspace_idx" ON "credit_buckets" USING btree ("workspace_id","kind","expires_at");--> statement-breakpoint
CREATE INDEX "credit_ledger_workspace_idx" ON "credit_ledger" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "credit_reservations_pending_idx" ON "credit_reservations" USING btree ("expires_at") WHERE "credit_reservations"."finished_at" is null;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_metered_counters" CHECK (least("usage_ledger"."cache_read_tokens", "usage_ledger"."cache_write_tokens", "usage_ledger"."reasoning_tokens", "usage_ledger"."sandbox_seconds", "usage_ledger"."storage_bytes") >= 0);