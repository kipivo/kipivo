CREATE TYPE "public"."bot_message_failure" AS ENUM('spending_limit_reached', 'loop_limit_reached');--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "failure_code" "bot_message_failure";