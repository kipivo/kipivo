CREATE TYPE "public"."mcp_availability" AS ENUM('all_workspaces', 'selected');--> statement-breakpoint
CREATE TYPE "public"."mcp_transport" AS ENUM('streamable_http', 'sse');--> statement-breakpoint
CREATE TABLE "mcp_server_workspaces" (
	"server_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	CONSTRAINT "mcp_server_workspaces_server_id_workspace_id_pk" PRIMARY KEY("server_id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE "mcp_servers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"endpoint_url" text NOT NULL,
	"transport" "mcp_transport" NOT NULL,
	"availability" "mcp_availability" NOT NULL,
	"encrypted_headers" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_server_workspaces" ADD CONSTRAINT "mcp_server_workspaces_server_id_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_server_workspaces" ADD CONSTRAINT "mcp_server_workspaces_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_server_workspaces_workspace_idx" ON "mcp_server_workspaces" USING btree ("workspace_id","server_id");--> statement-breakpoint
CREATE INDEX "mcp_servers_owner_idx" ON "mcp_servers" USING btree ("owner_id","id");