ALTER TABLE "files" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "artifact_kind" "artifact_kind";--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "file_id" uuid;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_run_artifact_key" UNIQUE("run_id","artifact_kind");--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_artifact_scope" CHECK (("files"."kind" = 'artifact_blob' AND "files"."run_id" IS NOT NULL AND "files"."artifact_kind" IS NOT NULL) OR ("files"."kind" = 'attachment' AND "files"."run_id" IS NULL AND "files"."artifact_kind" IS NULL));