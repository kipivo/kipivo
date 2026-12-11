#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { runServeCommand } from "./commands/serve.js";
import { createLocalUdsClient, readDaemonDiscovery } from "./uds-client.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function parseRepeatedMapFlags(args: string[], flag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== flag) continue;
    const entry = args[i + 1];
    if (!entry) continue;
    const eq = entry.indexOf("=");
    if (eq > 0 && eq < entry.length - 1) {
      result[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
  }
  return result;
}

async function main(): Promise<void> {
  const [, , command, ...rest] = process.argv;
  const stateDir = parseFlag(rest, "--state-dir");

  if (command === "serve") {
    const runnerBinaryPath = parseFlag(rest, "--runner-bin");
    const projectRootForSkills = parseFlag(rest, "--project-root");
    await runServeCommand({
      ...(stateDir ? { stateDir } : {}),
      ...(runnerBinaryPath ? { runnerBinaryPath } : {}),
      ...(projectRootForSkills ? { projectRootForSkills } : {}),
    });
    return;
  }

  const discovery = readDaemonDiscovery(stateDir);
  const client = createLocalUdsClient({
    socketPath: discovery.socketPath,
    token: discovery.token,
  });

  switch (command) {
    case "status": {
      const health = await client.health();
      console.log(JSON.stringify(health, null, 2));
      return;
    }
    case "workspaces": {
      const list = await client.workspaces.list();
      console.log(JSON.stringify(list, null, 2));
      return;
    }
    case "skills": {
      const list = await client.skills.list();
      console.log(JSON.stringify(list, null, 2));
      return;
    }
    case "stop": {
      const res = await client.daemon.shutdown({ reason: "cli stop" });
      console.log(JSON.stringify(res));
      return;
    }
    case "run": {
      const workspaceId = parseFlag(rest, "--workspace");
      const projectId = parseFlag(rest, "--project");
      const prompt = parseFlag(rest, "--prompt");
      if (!workspaceId || !projectId || !prompt) {
        throw new Error("Usage: kipivo run --workspace <id> --project <id> --prompt <text>");
      }
      const now = Date.now();
      const taskRes = await client.commands.execute({
        v: 1,
        commandId: `cmd_${randomUUID()}`,
        clientKind: "local",
        deviceId: "host-local-cli",
        workspaceId,
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
        nonce: randomUUID(),
        body: { type: "task.create", projectId, prompt },
      });
      if (!taskRes.ok) {
        throw new Error(`task.create failed: ${taskRes.code} ${taskRes.message}`);
      }
      const runRes = await client.commands.execute({
        v: 1,
        commandId: `cmd_${randomUUID()}`,
        clientKind: "local",
        deviceId: "host-local-cli",
        workspaceId,
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
        nonce: randomUUID(),
        body: { type: "run.start", taskId: String(taskRes.data.taskId) },
      });
      console.log(JSON.stringify({ task: taskRes, run: runRes }, null, 2));
      return;
    }
    case "backup": {
      const sub = rest[0];
      if (sub === "create") {
        const outputDir = parseFlag(rest, "--out");
        const res = await client.backup.create(outputDir ? { outputDir } : undefined);
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      if (sub === "verify") {
        const backupDbPath = rest[1] ?? parseFlag(rest, "--file");
        if (!backupDbPath) {
          throw new Error("Usage: kipivo backup verify <backup-db-path>");
        }
        const res = await client.backup.verify({ backupDbPath });
        console.log(JSON.stringify(res, null, 2));
        return;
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
        const res = await client.backup.exportWorkspace({
          workspaceId,
          ...(outputPath ? { outputPath } : {}),
        });
        console.log(JSON.stringify(res, null, 2));
        return;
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
        const res = await client.backup.importWorkspace({
          inputPath,
          ...(Object.keys(projectPathMap).length > 0 ? { projectPathMap } : {}),
          ...(targetWorkspaceId ? { targetWorkspaceId } : {}),
        });
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      throw new Error("Usage: kipivo workspace <export|import> ...");
    }
    case "diagnostics": {
      const sub = rest[0];
      if (sub !== "export") {
        throw new Error("Usage: kipivo diagnostics export [--out <file>]");
      }
      const outputPath = parseFlag(rest, "--out");
      const res = await client.diagnostics.export(outputPath ? { outputPath } : undefined);
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    default: {
      console.log(
        "Usage: kipivo <serve|status|workspaces|skills|run|backup|workspace|diagnostics|stop> [--state-dir <path>]",
      );
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
