CREATE TABLE "provider_credentials" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"purpose" text NOT NULL,
	"ciphertext" bytea NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"key_hint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_provider_credentials_owner" ON "provider_credentials" ("user_id","provider","purpose");--> statement-breakpoint
CREATE INDEX "idx_provider_credentials_user" ON "provider_credentials" ("user_id");--> statement-breakpoint
ALTER TABLE "provider_credentials" ADD CONSTRAINT "provider_credentials_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;