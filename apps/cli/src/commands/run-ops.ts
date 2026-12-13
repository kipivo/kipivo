import type { SteerMode } from "@kipivo/protocol/client";
import type { MergeStrategy } from "@kipivo/protocol/domain";
import {
  buildEnvelope,
  hasFlag,
  parseFlag,
  parseIntFlag,
  type ConnectedCliContext,
} from "../cli-args.js";

export async function handleRunCommand(
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, clientKind, deviceId, print } = ctx;
  const sub = rest[0];
  const modelProfile = parseFlag(rest, "--model");
  const workspaceId = parseFlag(rest, "--workspace");
  if (!workspaceId) throw new Error("Missing --workspace <id>");
  if (sub === "list") {
    print(await client.runs.list({ workspaceId }));
    return true;
  }
  if (sub === "diff" || sub === "check") {
    const runId = parseFlag(rest, "--run") ?? rest[1];
    if (!runId || !(await client.runs.list({ workspaceId })).some((r) => r.id === runId))
      throw new Error("Select a run in this workspace with --run");
    if (sub === "diff") {
      const result = await client.runs.diff({ runId });
      if (result.source === "unavailable") throw new Error("Git worktree unavailable");
      print(result);
      return true;
    }
    const digest = parseFlag(rest, "--digest");
    if (!digest) throw new Error("Pass --digest from kipivo run diff");
    print(
      await client.commands.execute(
        buildEnvelope({
          clientKind,
          deviceId,
          workspaceId,
          body: { type: "check.run", runId, digest },
        }),
      ),
    );
    return true;
  }
  if (sub === "start") {
    const taskId = parseFlag(rest, "--task") ?? rest[1];
    const executorMode = parseFlag(rest, "--mode") as "api" | "cli" | undefined;
    if (!taskId) throw new Error("Usage: kipivo run start --workspace <id> --task <taskId>");
    print(
      await client.commands.execute(
        buildEnvelope({
          clientKind,
          deviceId,
          workspaceId,
          body: {
            type: "run.start",
            ...(modelProfile ? { modelProfile, modelSelectionMode: "pinned" as const } : {}),
            ...(hasFlag(rest, "--worktree-only") ? { mode: "worktree_only" as const } : {}),
            taskId,
            ...(executorMode ? { executorMode } : {}),
          },
        }),
      ),
    );
    return true;
  }
  if (sub === "fork") {
    const parentRunId = parseFlag(rest, "--parent-run");
    const checkpointId = parseFlag(rest, "--checkpoint");
    const executorMode = parseFlag(rest, "--mode") as "api" | "cli" | undefined;
    if (!parentRunId || !checkpointId) {
      throw new Error(
        "Usage: kipivo run fork --workspace <id> --parent-run <runId> --checkpoint <checkpointId>",
      );
    }
    print(
      await client.commands.execute(
        buildEnvelope({
          clientKind,
          deviceId,
          workspaceId,
          body: {
            type: "run.fork",
            parentRunId,
            checkpointId,
            ...(executorMode ? { executorMode } : {}),
          },
        }),
      ),
    );
    return true;
  }
  if (sub === "cancel") {
    const runId = parseFlag(rest, "--run") ?? rest[1];
    const reason = parseFlag(rest, "--reason");
    const expectedVersion = parseIntFlag(rest, "--version");
    if (!runId) throw new Error("Usage: kipivo run cancel --workspace <id> --run <runId>");
    print(
      await client.commands.execute(
        buildEnvelope({
          clientKind,
          deviceId,
          workspaceId,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          body: {
            type: "run.cancel",
            runId,
            ...(reason ? { reason } : {}),
          },
        }),
      ),
    );
    return true;
  }
  if (sub === "steer") {
    const runId = parseFlag(rest, "--run") ?? rest[1];
    const message = parseFlag(rest, "--message");
    const mode = (parseFlag(rest, "--mode") ?? "queue") as SteerMode;
    if (!runId || !message) {
      throw new Error(
        "Usage: kipivo run steer --workspace <id> --run <runId> --message <text> [--mode queue|interrupt]",
      );
    }
    print(
      await client.commands.execute(
        buildEnvelope({
          clientKind,
          deviceId,
          workspaceId,
          body: { type: "run.steer", runId, message, mode },
        }),
      ),
    );
    return true;
  }
  if (sub === "merge") {
    const runId = parseFlag(rest, "--run") ?? rest[1];
    const strategy = (parseFlag(rest, "--strategy") ?? "squash") as MergeStrategy;
    const expectedHeadSha = parseFlag(rest, "--expected-head");
    const digest = parseFlag(rest, "--digest");
    if (!runId || !expectedHeadSha || !digest) {
      throw new Error(
        "Usage: kipivo run merge --workspace <id> --run <runId> [--strategy squash|rebase|ff|keep_branch] --expected-head <sha> --digest <reviewed-tree>",
      );
    }
    print(
      await client.commands.execute(
        buildEnvelope({
          clientKind,
          deviceId,
          workspaceId,
          body: { type: "merge.execute", runId, strategy, expectedHeadSha, digest },
        }),
      ),
    );
    return true;
  }
  validateShorthand(rest);
  // Shorthand: kipivo run --workspace <id> --project <id> --prompt <text>
  const projectId = parseFlag(rest, "--project");
  const prompt = parseFlag(rest, "--prompt");
  if (!projectId || !prompt) {
    throw new Error(
      "Usage: kipivo run <start|list|cancel|steer|diff|check|merge|fork> OR kipivo run --workspace <id> --project <id> --prompt <text>",
    );
  }
  const taskRes = await client.commands.execute(
    buildEnvelope({
      clientKind,
      deviceId,
      workspaceId,
      body: {
        type: "task.create",
        projectId,
        prompt,
        ...(modelProfile ? { modelProfile } : {}),
      },
    }),
  );
  if (!taskRes.ok) {
    throw new Error(`task.create failed: ${taskRes.code} ${taskRes.message}`);
  }
  const runRes = await client.commands.execute(
    buildEnvelope({
      clientKind,
      deviceId,
      workspaceId,
      body: {
        type: "run.start",
        taskId: String(taskRes.data.taskId),
        ...(hasFlag(rest, "--worktree-only") ? { mode: "worktree_only" as const } : {}),
      },
    }),
  );
  print({ task: taskRes, run: runRes });
  return true;
}

// A typo must never fall through to task.create, even after global options.
function validateShorthand(args: readonly string[]) {
  const valued = new Set([
    "--workspace",
    "--project",
    "--prompt",
    "--model",
    "--state-dir",
    "--host",
    "--host-id",
    "--host-pubkey",
    "--relay-token",
    "--device-id",
  ]);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === "--json" || flag === "--worktree-only") continue;
    if (!valued.delete(flag))
      throw new Error("Unknown run subcommand or option. Run kipivo --help for usage.");
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error("Missing value for " + flag);
  }
}
