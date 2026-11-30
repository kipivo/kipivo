CREATE TABLE "frozen_sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_operations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_audit_logs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"actor_email" text NOT NULL,
	"action" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"metadata" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "frozen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runner_tokens" ADD COLUMN "frozen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runners" ADD COLUMN "registered_by_user_id" uuid;--> statement-breakpoint
CREATE INDEX "frozen_sessions_expiry_idx" ON "frozen_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "model_operations_recent_idx" ON "model_operations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ops_audit_actor_idx" ON "ops_audit_logs" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "ops_audit_target_idx" ON "ops_audit_logs" USING btree ("target_id","created_at");--> statement-breakpoint
CREATE INDEX "ops_audit_time_idx" ON "ops_audit_logs" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runners_registered_by_user_id_users_id_fk" FOREIGN KEY ("registered_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runners_registrant_idx" ON "runners" USING btree ("registered_by_user_id");
--> statement-breakpoint
CREATE FUNCTION "public"."reject_ops_audit_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'operations audit records are append-only' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "ops_audit_rows_append_only"
BEFORE UPDATE OR DELETE ON "public"."ops_audit_logs"
FOR EACH ROW EXECUTE FUNCTION "public"."reject_ops_audit_mutation"();
--> statement-breakpoint
CREATE TRIGGER "ops_audit_table_append_only"
BEFORE TRUNCATE ON "public"."ops_audit_logs"
FOR EACH STATEMENT EXECUTE FUNCTION "public"."reject_ops_audit_mutation"();
