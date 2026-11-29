CREATE TYPE "public"."mcp_invocation_state" AS ENUM('pending', 'started', 'complete', 'failed');--> statement-breakpoint
CREATE TABLE "bot_capabilities" (
	"bot_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	CONSTRAINT "bot_capabilities_bot_id_server_id_pk" PRIMARY KEY("bot_id","server_id")
);
--> statement-breakpoint
CREATE TABLE "mcp_invocations" (
	"turn_id" uuid PRIMARY KEY NOT NULL,
	"server_id" uuid NOT NULL,
	"server_url" text NOT NULL,
	"approval_id" uuid,
	"tool" text NOT NULL,
	"parameters" jsonb NOT NULL,
	"status" "mcp_invocation_state" NOT NULL,
	CONSTRAINT "mcp_invocations_approval_id_unique" UNIQUE("approval_id")
);
--> statement-breakpoint
ALTER TABLE "bot_capabilities" ADD CONSTRAINT "bot_capabilities_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_capabilities" ADD CONSTRAINT "bot_capabilities_server_id_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_invocations" ADD CONSTRAINT "mcp_invocations_turn_id_cloud_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."cloud_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_invocations" ADD CONSTRAINT "mcp_invocations_server_id_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_invocations" ADD CONSTRAINT "mcp_invocations_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_capabilities_server_idx" ON "bot_capabilities" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX "mcp_invocations_server_idx" ON "mcp_invocations" USING btree ("server_id");