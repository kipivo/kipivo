ALTER TYPE "public"."message_kind" ADD VALUE 'external_question';--> statement-breakpoint
ALTER TYPE "public"."channel_provider" ADD VALUE 'slack';--> statement-breakpoint
ALTER TYPE "public"."channel_provider" ADD VALUE 'discord';--> statement-breakpoint
ALTER TYPE "public"."channel_provider" ADD VALUE 'feishu';--> statement-breakpoint
ALTER TABLE "channel_link_challenges" ADD COLUMN "provider" "channel_provider" DEFAULT 'telegram' NOT NULL;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD COLUMN "channel_binding_id" uuid;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD COLUMN "guest_question" boolean DEFAULT false NOT NULL;