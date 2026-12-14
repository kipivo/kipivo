import type { DatabaseSync } from "node:sqlite";
import type { BotMcpScope, BotMcpServer, BotMcpCall, BotMcpTarget } from "@kipivo/protocol/domain";

import type { PiGrant, PiActivity } from "@kipivo/protocol/domain";
// Optional extension state shares the Core database and the Bot deletion boundary.
const BOT_PI_SQL = `
CREATE TABLE IF NOT EXISTS bot_pi_grants (
 workspace_id TEXT NOT NULL, bot_id TEXT NOT NULL, source TEXT NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),
 PRIMARY KEY(workspace_id,bot_id,source),
 FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bot_pi_activity (
 seq INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, bot_id TEXT NOT NULL,
 request_id TEXT NOT NULL, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(json_valid(body)),
 FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bot_pi_scope ON bot_pi_activity(workspace_id,bot_id,request_id,seq);
`;
export const BOT_MCP_SQL = `
CREATE TABLE IF NOT EXISTS bot_mcp_servers (
 workspace_id TEXT NOT NULL,
 bot_id TEXT NOT NULL,
 server_id TEXT NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),
 PRIMARY KEY(workspace_id,bot_id,server_id),
 FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bot_mcp_calls (
 seq INTEGER PRIMARY KEY,
 workspace_id TEXT NOT NULL,
 bot_id TEXT NOT NULL,
 id TEXT NOT NULL UNIQUE,
 body TEXT NOT NULL CHECK(json_valid(body)),
 status TEXT GENERATED ALWAYS AS (json_extract(body,'$.status')),
 FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bot_mcp_calls_scope ON bot_mcp_calls(workspace_id,bot_id,seq);
CREATE INDEX IF NOT EXISTS bot_mcp_pending ON bot_mcp_calls(status) WHERE status IN ('pending','running');
`;
const decode = <T>(row: Record<string, unknown>) => JSON.parse(String(row.body)) as T;

export class BotMcpStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(BOT_PI_SQL);
  }
  grants({ workspaceId, botId }: BotMcpScope) {
    return this.db
      .prepare(
        "SELECT body FROM bot_pi_grants WHERE workspace_id=:workspaceId AND bot_id=:botId ORDER BY source",
      )
      .all({ workspaceId, botId })
      .map(decode<PiGrant>);
  }
  configure(grant: PiGrant) {
    this.db
      .prepare("INSERT OR REPLACE INTO bot_pi_grants VALUES(:workspaceId,:botId,:key,:body)")
      .run({
        workspaceId: grant.workspaceId,
        botId: grant.botId,
        key: grant.key,
        body: JSON.stringify(grant),
      });
  }
  record(event: PiActivity) {
    const { workspaceId, botId, requestId, id } = event;
    this.db
      .prepare(
        "INSERT INTO bot_pi_activity(workspace_id,bot_id,request_id,id,body) VALUES(:workspaceId,:botId,:requestId,:id,:body) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
      )
      .run({
        workspaceId,
        botId,
        requestId,
        id,
        body: JSON.stringify({ ...event, review: undefined }),
      });
  }
  activity({ workspaceId, botId, requestId }: BotMcpScope & { requestId?: string }) {
    return this.db
      .prepare(
        "SELECT body FROM bot_pi_activity WHERE workspace_id=:workspaceId AND bot_id=:botId AND (:requestId IS NULL OR request_id=:requestId) ORDER BY seq DESC LIMIT 40",
      )
      .all({ workspaceId, botId, requestId: requestId ?? null })
      .map(decode<PiActivity>);
  }
  list(scope: BotMcpScope) {
    return this.db
      .prepare(
        "SELECT body FROM bot_mcp_servers WHERE workspace_id=:workspaceId AND bot_id=:botId ORDER BY server_id",
      )
      .all({ workspaceId: scope.workspaceId, botId: scope.botId })
      .map(decode<BotMcpServer>);
  }
  get(target: BotMcpTarget) {
    const row = this.db
      .prepare(
        "SELECT body FROM bot_mcp_servers WHERE workspace_id=:workspaceId AND bot_id=:botId AND server_id=:serverId",
      )
      .get({ workspaceId: target.workspaceId, botId: target.botId, serverId: target.serverId });
    return row && decode<BotMcpServer>(row);
  }
  replace(target: BotMcpTarget, server?: BotMcpServer) {
    const { workspaceId, botId, serverId } = target;
    this.db
      .prepare(
        "UPDATE bot_mcp_calls SET body=json_set(body,'$.status','cancelled') WHERE workspace_id=:workspaceId AND bot_id=:botId AND status='pending' AND json_extract(body,'$.serverId')=:serverId",
      )
      .run({ workspaceId, botId, serverId });
    if (!server) {
      this.db
        .prepare(
          "DELETE FROM bot_mcp_servers WHERE workspace_id=:workspaceId AND bot_id=:botId AND server_id=:serverId",
        )
        .run({ workspaceId, botId, serverId });
      return;
    }
    this.db
      .prepare(
        "INSERT INTO bot_mcp_servers(workspace_id,bot_id,server_id,body) VALUES (:workspaceId,:botId,:serverId,:server) ON CONFLICT(workspace_id,bot_id,server_id) DO UPDATE SET body=excluded.body",
      )
      .run({ workspaceId, botId, serverId, server: JSON.stringify(server) });
  }
  // Interrupted calls are never retried. A preview cannot survive a Core restart.
  recover() {
    this.db.exec(
      "UPDATE bot_pi_activity SET body=json_set(body,'$.status',CASE json_extract(body,'$.status') WHEN 'running' THEN 'uncertain' ELSE 'expired' END) WHERE json_extract(body,'$.status') IN ('running','pending')",
    );
    this.db
      .prepare(
        "UPDATE bot_mcp_calls SET body=json_set(body,'$.status',CASE WHEN status='running' THEN 'uncertain' ELSE 'cancelled' END) WHERE status IN ('pending','running')",
      )
      .run();
  }
  expire(now: string) {
    this.db
      .prepare(
        "UPDATE bot_mcp_calls SET body=json_set(body,'$.status','expired') WHERE status='pending' AND json_extract(body,'$.expiresAt')<=?",
      )
      .run(now);
  }
  insert(call: BotMcpCall) {
    this.db
      .prepare(
        "INSERT INTO bot_mcp_calls(workspace_id,bot_id,id,body) VALUES (:workspaceId,:botId,:callId,:call)",
      )
      .run({
        workspaceId: call.workspaceId,
        botId: call.botId,
        callId: call.id,
        call: JSON.stringify(call),
      });
  }
  call(scope: BotMcpScope, id: string) {
    const row = this.db
      .prepare(
        "SELECT body FROM bot_mcp_calls WHERE workspace_id=:workspaceId AND bot_id=:botId AND id=:id",
      )
      .get({ workspaceId: scope.workspaceId, botId: scope.botId, id });
    return row && decode<BotMcpCall>(row);
  }
  transition(call: BotMcpCall, status: BotMcpCall["status"]) {
    const result = this.db
      .prepare(
        "UPDATE bot_mcp_calls SET body=json_set(body,'$.status',:status) WHERE workspace_id=:workspaceId AND bot_id=:botId AND id=:callId AND status=:expectedStatus AND json_extract(body,'$.digest')=:digest",
      )
      .run({
        status,
        workspaceId: call.workspaceId,
        botId: call.botId,
        callId: call.id,
        expectedStatus: call.status,
        digest: call.digest,
      });
    if (result.changes !== 1) throw new Error("MCP_CALL_CONFLICT");
    return { ...call, status };
  }
  history(scope: BotMcpScope, before?: string) {
    return this.db
      .prepare(
        "SELECT body FROM bot_mcp_calls WHERE workspace_id=:workspaceId AND bot_id=:botId AND (:before IS NULL OR seq<(SELECT seq FROM bot_mcp_calls WHERE id=:before AND workspace_id=:workspaceId AND bot_id=:botId)) ORDER BY seq DESC LIMIT 50",
      )
      .all({ workspaceId: scope.workspaceId, botId: scope.botId, before: before ?? null })
      .map(decode<BotMcpCall>);
  }
}
