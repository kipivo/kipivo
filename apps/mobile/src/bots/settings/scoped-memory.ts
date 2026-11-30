import type { RpcInput, RpcOutput } from "@kipivo/protocol";

export type MemoryScope = RpcInput["memories"]["create"]["scope"];
type Memory = RpcOutput["memories"]["create"];

type ScopeContext = { workspaceId: string; botId?: string; scope: MemoryScope };

export function visibleMemories(rows: Memory[], { workspaceId, botId, scope }: ScopeContext) {
  return rows.filter(
    (row) =>
      row.workspaceId === workspaceId &&
      row.scope === scope &&
      row.botId === (scope === "bot" ? botId : null),
  );
}

export function newMemory(
  { workspaceId, botId, scope }: ScopeContext,
  content: string,
): RpcInput["memories"]["create"] {
  return { workspaceId, botId: scope === "bot" ? botId : null, scope, content: content.trim() };
}
