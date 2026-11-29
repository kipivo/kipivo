CREATE TYPE "public"."skill_availability" AS ENUM('all_workspaces', 'selected');--> statement-breakpoint
CREATE TABLE "skill_workspaces" (
	"skill_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	CONSTRAINT "skill_workspaces_skill_id_workspace_id_pk" PRIMARY KEY("skill_id","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "availability" "skill_availability" DEFAULT 'selected' NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_workspaces" ADD CONSTRAINT "skill_workspaces_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_workspaces" ADD CONSTRAINT "skill_workspaces_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skill_workspaces_workspace_idx" ON "skill_workspaces" USING btree ("workspace_id","skill_id");--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "bot_skills_workspace_only" CHECK ("skills"."created_by_bot_id" is null or "skills"."availability" = 'selected');