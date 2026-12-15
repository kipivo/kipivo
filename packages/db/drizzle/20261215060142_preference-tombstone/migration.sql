ALTER TABLE "user_preference" ADD COLUMN "synced" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preference" ADD COLUMN "deleted_at" timestamp with time zone;