CREATE TABLE "user_preferences" (
	"user_id" text PRIMARY KEY,
	"locale" text DEFAULT 'system' NOT NULL,
	"theme" text DEFAULT 'system' NOT NULL,
	"send_key" text DEFAULT 'enter' NOT NULL,
	"expand_tools" boolean DEFAULT false NOT NULL,
	"terminal_font_size" integer DEFAULT 12 NOT NULL,
	"custom_instructions" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;