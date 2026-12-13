import type { DatabaseSync } from "node:sqlite";
import type { BotMcpScope, BotMcpServer, BotMcpCall, BotMcpTarget } from "@kipivo/protocol/domain";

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
  constructor(private readonly db: DatabaseSync) {}
  list(scope: BotMcpScope) {
    return this.db
      .prepare(
        "SELECT body FROM bot_mcp_servers WHERE workspace_id=? AND bot_id=? ORDER BY server_id",
      )
      .all(scope.workspaceId, scope.botId)
      .map(decode<BotMcpServer>);
  }
  get(target: BotMcpTarget) {
    const row = this.db
      .prepare("SELECT body FROM bot_mcp_servers WHERE workspace_id=? AND bot_id=? AND server_id=?")
      .get(target.workspaceId, target.botId, target.serverId);
    return row && decode<BotMcpServer>(row);
  }
  replace(target: BotMcpTarget, server?: BotMcpServer) {
    const { workspaceId, botId, serverId } = target;
    this.db
      .prepare(
        "UPDATE bot_mcp_calls SET body=json_set(body,'$.status','cancelled') WHERE workspace_id=? AND bot_id=? AND status='pending' AND json_extract(body,'$.serverId')=?",
      )
      .run(workspaceId, botId, serverId);
    if (!server) {
      this.db
        .prepare("DELETE FROM bot_mcp_servers WHERE workspace_id=? AND bot_id=? AND server_id=?")
        .run(workspaceId, botId, serverId);
      return;
    }
    this.db
      .prepare(
        "INSERT INTO bot_mcp_servers(workspace_id,bot_id,server_id,body) VALUES (?,?,?,?) ON CONFLICT(workspace_id,bot_id,server_id) DO UPDATE SET body=excluded.body",
      )
      .run(workspaceId, botId, serverId, JSON.stringify(server));
  }
  // Interrupted calls are never retried. A preview cannot survive a Core restart.
  recover() {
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
      .prepare("INSERT INTO bot_mcp_calls(workspace_id,bot_id,id,body) VALUES (?,?,?,?)")
      .run(call.workspaceId, call.botId, call.id, JSON.stringify(call));
  }
  call(scope: BotMcpScope, id: string) {
    const row = this.db
      .prepare("SELECT body FROM bot_mcp_calls WHERE workspace_id=? AND bot_id=? AND id=?")
      .get(scope.workspaceId, scope.botId, id);
    return row && decode<BotMcpCall>(row);
  }
  transition(call: BotMcpCall, status: BotMcpCall["status"]) {
    const result = this.db
      .prepare(
        "UPDATE bot_mcp_calls SET body=json_set(body,'$.status',?) WHERE workspace_id=? AND bot_id=? AND id=? AND status=? AND json_extract(body,'$.digest')=?",
      )
      .run(status, call.workspaceId, call.botId, call.id, call.status, call.digest);
    if (result.changes !== 1) throw new Error("MCP_CALL_CONFLICT");
    return { ...call, status };
  }
  history(scope: BotMcpScope, before?: string) {
    return this.db
      .prepare(
        "SELECT body FROM bot_mcp_calls WHERE workspace_id=? AND bot_id=? AND (? IS NULL OR seq<(SELECT seq FROM bot_mcp_calls WHERE id=? AND workspace_id=? AND bot_id=?)) ORDER BY seq DESC LIMIT 50",
      )
      .all(
        scope.workspaceId,
        scope.botId,
        before ?? null,
        before ?? null,
        scope.workspaceId,
        scope.botId,
      )
      .map(decode<BotMcpCall>);
  }
}
