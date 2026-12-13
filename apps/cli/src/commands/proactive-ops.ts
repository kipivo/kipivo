import {
  hasFlag,
  parseFlag,
  parseIntFlag,
  parseRepeatedMapFlags,
  type ConnectedCliContext,
} from "../cli-args.js";
import { readDaemonDiscovery, streamLocalUdsEvents } from "../uds-client.js";

/**
 * Handles proactive, observability, and backup/portability CLI commands:
 * goals, memory, routines, events, search, backup, workspace, and diagnostics.
 */
export async function handleProactiveOpsCommand(
  command: string,
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, stateDir, io, print } = ctx;

  switch (command) {
    case "goals": {
      const sub = rest[0];
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) throw new Error("Missing --workspace <id>");
      if (sub === "create") {
        const title = parseFlag(rest, "--title");
        const kind = parseFlag(rest, "--kind") as "outcome" | "ongoing" | undefined;
        const description = parseFlag(rest, "--description");
        if (!title) throw new Error("Usage: kipivo goals create --workspace <id> --title <text>");
        print(
          await client.goals.create({
            workspaceId,
            title,
            ...(kind ? { kind } : {}),
            ...(description ? { description } : {}),
          }),
        );
        return true;
      }
      if (sub === "add-task") {
        const goalId = parseFlag(rest, "--goal");
        const title = parseFlag(rest, "--title");
        const worker = parseFlag(rest, "--worker") as "human" | "agent" | undefined;
        if (!goalId || !title) {
          throw new Error(
            "Usage: kipivo goals add-task --workspace <id> --goal <goalId> --title <text>",
          );
        }
        print(
          await client.goals.addTask({
            workspaceId,
            goalId,
            title,
            ...(worker ? { worker } : {}),
          }),
        );
        return true;
      }
      if (sub === "progress") {
        const goalId = parseFlag(rest, "--goal");
        const summary = parseFlag(rest, "--summary");
        if (!goalId || !summary) {
          throw new Error(
            "Usage: kipivo goals progress --workspace <id> --goal <goalId> --summary <text>",
          );
        }
        print(await client.goals.recordProgress({ workspaceId, goalId, summary }));
        return true;
      }
      print(await client.goals.list({ workspaceId }));
      return true;
    }
    case "memory": {
      const sub = rest[0];
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) throw new Error("Missing --workspace <id>");
      if (sub === "record") {
        const key = parseFlag(rest, "--key");
        const value = parseFlag(rest, "--value");
        const sourceRef = parseFlag(rest, "--source") ?? "cli";
        if (!key || !value) {
          throw new Error("Usage: kipivo memory record --workspace <id> --key <key> --value <val>");
        }
        print(await client.memory.record({ workspaceId, key, value, sourceRef }));
        return true;
      }
      if (sub === "resolve") {
        const key = parseFlag(rest, "--key");
        const chosenValue = parseFlag(rest, "--value");
        const sourceRef = parseFlag(rest, "--source") ?? "cli:resolved";
        if (!key || !chosenValue) {
          throw new Error(
            "Usage: kipivo memory resolve --workspace <id> --key <key> --value <chosenVal>",
          );
        }
        print(await client.memory.resolveConflict({ workspaceId, key, chosenValue, sourceRef }));
        return true;
      }
      print(await client.memory.list({ workspaceId }));
      return true;
    }
    case "routines": {
      const sub = rest[0];
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) throw new Error("Missing --workspace <id>");
      if (sub === "create") {
        const name = parseFlag(rest, "--name");
        const prompt = parseFlag(rest, "--prompt");
        const intervalSeconds = parseIntFlag(rest, "--interval", 3600) ?? 3600;
        const goalId = parseFlag(rest, "--goal");
        if (!name || !prompt) {
          throw new Error(
            "Usage: kipivo routines create --workspace <id> --name <name> --prompt <text> [--interval 3600]",
          );
        }
        print(
          await client.routines.create({
            workspaceId,
            name,
            prompt,
            intervalSeconds,
            ...(goalId ? { goalId } : {}),
          }),
        );
        return true;
      }
      print(await client.routines.list({ workspaceId }));
      return true;
    }
    case "events": {
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) {
        throw new Error("Usage: kipivo events --workspace <id> [--after-seq 0] [--follow]");
      }
      const afterSeq = parseIntFlag(rest, "--after-seq", 0) ?? 0;
      const limit = parseIntFlag(rest, "--limit");
      if (hasFlag(rest, "--follow")) {
        const discovery = readDaemonDiscovery(stateDir);
        await streamLocalUdsEvents({
          socketPath: discovery.socketPath,
          token: discovery.token,
          workspaceId,
          afterSeq,
          ...(io.signal ? { signal: io.signal } : {}),
          onEvent(event) {
            io.stdout(JSON.stringify(event));
          },
        });
        return true;
      }
      print(
        await client.events.list({
          workspaceId,
          afterSeq,
          ...(limit !== undefined ? { limit } : {}),
        }),
      );
      return true;
    }
    case "search": {
      const workspaceId = parseFlag(rest, "--workspace");
      const query = parseFlag(rest, "--query");
      const limit = parseIntFlag(rest, "--limit");
      if (!workspaceId || query === undefined) {
        throw new Error("Usage: kipivo search --workspace <id> --query <text>");
      }
      print(
        await client.search.query({
          workspaceId,
          query,
          ...(limit !== undefined ? { limit } : {}),
        }),
      );
      return true;
    }
    case "backup": {
      const sub = rest[0];
      if (sub === "create") {
        const outputDir = parseFlag(rest, "--out");
        print(await client.backup.create(outputDir ? { outputDir } : undefined));
        return true;
      }
      if (sub === "verify") {
        const backupDbPath = rest[1] ?? parseFlag(rest, "--file");
        if (!backupDbPath) {
          throw new Error("Usage: kipivo backup verify <backup-db-path>");
        }
        print(await client.backup.verify({ backupDbPath }));
        return true;
      }
      throw new Error("Usage: kipivo backup <create|verify> [--out <dir> | <backup-db-path>]");
    }
    case "workspace": {
      const sub = rest[0];
      if (sub === "export") {
        const workspaceId = parseFlag(rest, "--workspace") ?? rest[1];
        const outputPath = parseFlag(rest, "--out");
        if (!workspaceId) {
          throw new Error("Usage: kipivo workspace export <workspaceId> [--out <file>]");
        }
        print(
          await client.backup.exportWorkspace({
            workspaceId,
            ...(outputPath ? { outputPath } : {}),
          }),
        );
        return true;
      }
      if (sub === "import") {
        const inputPath = parseFlag(rest, "--file") ?? rest[1];
        if (!inputPath) {
          throw new Error(
            "Usage: kipivo workspace import <file> [--remap <oldPath>=<newPath>] [--workspace-id <id>]",
          );
        }
        const projectPathMap = parseRepeatedMapFlags(rest, "--remap");
        const targetWorkspaceId = parseFlag(rest, "--workspace-id");
        print(
          await client.backup.importWorkspace({
            inputPath,
            ...(Object.keys(projectPathMap).length > 0 ? { projectPathMap } : {}),
            ...(targetWorkspaceId ? { targetWorkspaceId } : {}),
          }),
        );
        return true;
      }
      throw new Error("Usage: kipivo workspace <export|import> ...");
    }
    case "diagnostics": {
      const sub = rest[0];
      if (sub !== "export") {
        throw new Error("Usage: kipivo diagnostics export [--out <file>]");
      }
      const outputPath = parseFlag(rest, "--out");
      print(await client.diagnostics.export(outputPath ? { outputPath } : undefined));
      return true;
    }
    default:
      return false;
  }
}
