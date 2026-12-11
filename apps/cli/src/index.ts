#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { runServeCommand } from "./commands/serve.js";
import { createLocalUdsClient, readDaemonDiscovery } from "./uds-client.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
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
    default: {
      console.log("Usage: kipivo <serve|status|workspaces|skills|run|stop> [--state-dir <path>]");
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
