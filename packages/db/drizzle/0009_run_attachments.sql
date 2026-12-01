ALTER TABLE "messages" ADD COLUMN "file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;