CREATE TABLE "bot_template_skills" (
	"bot_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	CONSTRAINT "bot_template_skills_bot_id_skill_id_pk" PRIMARY KEY("bot_id","skill_id")
);
--> statement-breakpoint
ALTER TABLE "bot_template_skills" ADD CONSTRAINT "bot_template_skills_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_template_skills" ADD CONSTRAINT "bot_template_skills_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;