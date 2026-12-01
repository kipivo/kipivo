CREATE TABLE "prompt_links" (
	"ref_hash" text PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"encrypted_text" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "prompt_links" ADD CONSTRAINT "prompt_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_links" ADD CONSTRAINT "prompt_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_links" ADD CONSTRAINT "prompt_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prompt_links_workspace_idx" ON "prompt_links" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "prompt_links_project_idx" ON "prompt_links" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "prompt_links_creator_idx" ON "prompt_links" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "prompt_links_expiry_idx" ON "prompt_links" USING btree ("expires_at");