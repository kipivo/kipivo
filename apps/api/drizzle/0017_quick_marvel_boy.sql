ALTER TABLE "artifacts" DROP CONSTRAINT "artifacts_file_id_files_id_fk";
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "purge_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "files_expiry_idx" ON "files" USING btree ("expires_at","id") WHERE "files"."expires_at" is not null;--> statement-breakpoint
CREATE INDEX "artifacts_file_idx" ON "artifacts" USING btree ("file_id") WHERE "artifacts"."file_id" is not null;--> statement-breakpoint
CREATE INDEX "usage_ledger_unsettled_idx" ON "usage_ledger" USING btree ("created_at","id") WHERE "usage_ledger"."settled_at" is null;