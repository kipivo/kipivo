import type { SteerMode } from "@kipivo/protocol/client";
import type {
  ApprovalDecision,
  ApprovalScopeGrant,
  MergeStrategy,
  PtyOwner,
  PtySignal,
} from "@kipivo/protocol/domain";
import {
  buildEnvelope,
  formatOutput,
  hasFlag,
  parseFlag,
  parseIntFlag,
  type ConnectedCliContext,
} from "../cli-args.js";
import { readDaemonDiscovery } from "../uds-client.js";
import { runPtyAttach } from "./pty-attach.js";

/**
 * Handles core workspace execution commands:
 * workspaces, projects, task, run, approval, review, and pty.
 */
export async function handleWorkspaceOpsCommand(
  command: string,
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, clientKind, deviceId, stateDir, hostUrl, ndjson, io, print } = ctx;

  switch (command) {
    case "workspaces": {
      const sub = rest[0];
      if (sub === "create") {
        const name = parseFlag(rest, "--name") ?? rest[1];
        if (!name) throw new Error("Usage: kipivo workspaces create --name <name>");
        print(await client.workspaces.create({ name }));
        return true;
      }
      print(await client.workspaces.list());
      return true;
    }
    case "projects": {
      const sub = rest[0];
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) throw new Error("Missing --workspace <id>");
      if (sub === "register") {
        const name = parseFlag(rest, "--name");
        const kind = (parseFlag(rest, "--kind") ?? "git") as "git" | "directory";
        const rootPath = parseFlag(rest, "--root");
        const defaultBranch = parseFlag(rest, "--branch");
        if (!name || !rootPath) {
          throw new Error(
            "Usage: kipivo projects register --workspace <id> --name <name> --root <path> [--kind git|directory]",
          );
        }
        print(
          await client.projects.register({
            workspaceId,
            name,
            kind,
            rootPath,
            ...(defaultBranch ? { defaultBranch } : {}),
          }),
        );
        return true;
      }
      print(await client.projects.list({ workspaceId }));
      return true;
    }
    case "task": {
      const sub = rest[0];
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) throw new Error("Missing --workspace <id>");
      if (sub === "list") {
        print(await client.tasks.list({ workspaceId }));
        return true;
      }
      if (sub === "create") {
        const projectId = parseFlag(rest, "--project");
        const prompt = parseFlag(rest, "--prompt");
        if (!projectId || !prompt) {
          throw new Error(
            "Usage: kipivo task create --workspace <id> --project <id> --prompt <text>",
          );
        }
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              body: { type: "task.create", projectId, prompt },
            }),
          ),
        );
        return true;
      }
      throw new Error("Usage: kipivo task <create|list> --workspace <id> ...");
    }
    case "run": {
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
    case "approval": {
      const sub = rest[0];
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) throw new Error("Missing --workspace <id>");
      if (sub === "list") {
        print(await client.approvals.list({ workspaceId }));
        return true;
      }
      if (sub === "preview") {
        if (clientKind !== "local") throw new Error("Preview approvals on the host");
        const id = parseFlag(rest, "--approval"),
          digest = parseFlag(rest, "--digest");
        if (!id || !digest) throw new Error("Missing --approval or --digest");
        const preview = await client.approvals.preview({ workspaceId, id, digest });
        if (!preview) throw new Error("No live preview for this approval");
        print({ id, preview });
        return true;
      }
      if (sub === "respond") {
        const approvalId = parseFlag(rest, "--approval") ?? rest[1];
        const decision = parseFlag(rest, "--decision") as ApprovalDecision | undefined;
        const digest = parseFlag(rest, "--digest");
        const scopeGrant = parseFlag(rest, "--scope") as ApprovalScopeGrant | undefined;
        const comment = parseFlag(rest, "--comment");
        const expectedVersion = parseIntFlag(rest, "--version");
        if (!approvalId || !decision || !digest) {
          throw new Error(
            "Usage: kipivo approval respond --workspace <id> --approval <id> --decision allow|deny --digest <sha256>",
          );
        }
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
              body: {
                type: "approval.respond",
                approvalId,
                decision,
                digest,
                ...(scopeGrant ? { scopeGrant } : {}),
                ...(comment ? { comment } : {}),
              },
            }),
          ),
        );
        return true;
      }
      throw new Error("Usage: kipivo approval <list|preview|respond> --workspace <id> ...");
    }
    case "review": {
      const sub = rest[0];
      if (sub === "list") {
        const runId = parseFlag(rest, "--run") ?? rest[1];
        if (!runId) throw new Error("Usage: kipivo review list --run <runId>");
        print(await client.reviews.list({ runId }));
        return true;
      }
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) throw new Error("Missing --workspace <id>");
      if (sub === "comment") {
        const runId = parseFlag(rest, "--run");
        const file = parseFlag(rest, "--file");
        const lineStart = parseIntFlag(rest, "--line-start", 1);
        const lineEnd = parseIntFlag(rest, "--line-end", lineStart);
        const hunkHash = parseFlag(rest, "--hunk-hash") ?? "hunk_manual";
        const body = parseFlag(rest, "--body");
        const steerRun = hasFlag(rest, "--steer");
        const steerMode = parseFlag(rest, "--mode") as SteerMode | undefined;
        if (!runId || !file || !body || lineStart === undefined || lineEnd === undefined) {
          throw new Error(
            "Usage: kipivo review comment --workspace <id> --run <runId> --file <path> --line-start <n> [--line-end <n>] --body <text> [--steer]",
          );
        }
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              body: {
                type: "review.comment.add",
                runId,
                file,
                lineStart,
                lineEnd,
                hunkHash,
                body,
                ...(steerRun ? { steerRun: true } : {}),
                ...(steerMode ? { steerMode } : {}),
              },
            }),
          ),
        );
        return true;
      }
      if (sub === "resolve") {
        const commentId = parseFlag(rest, "--comment") ?? rest[1];
        const expectedVersion = parseIntFlag(rest, "--version");
        if (!commentId) {
          throw new Error("Usage: kipivo review resolve --workspace <id> --comment <commentId>");
        }
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
              body: { type: "review.comment.resolve", commentId },
            }),
          ),
        );
        return true;
      }
      throw new Error("Usage: kipivo review <comment|resolve|list> ...");
    }
    case "pty": {
      const sub = rest[0];
      if (sub === "snapshot") {
        const ptyId = parseFlag(rest, "--pty") ?? rest[1];
        if (!ptyId) throw new Error("Usage: kipivo pty snapshot --pty <ptyId>");
        const snapshot = await client.pty.snapshot({ ptyId });
        print(snapshot ?? { ptyId, status: "no_snapshot_yet" });
        return true;
      }
      if (sub === "attach") {
        const ptyId = parseFlag(rest, "--pty") ?? rest[1];
        const workspaceId = parseFlag(rest, "--workspace");
        const once = hasFlag(rest, "--once");
        if (!ptyId) {
          throw new Error("Usage: kipivo pty attach --workspace <id> --pty <ptyId> [--once]");
        }
        if (once || !workspaceId || hostUrl) {
          const snapshot = await client.pty.snapshot({ ptyId });
          print(snapshot ?? { ptyId, status: "no_snapshot_yet" });
          return true;
        }
        const discovery = readDaemonDiscovery(stateDir);
        const result = await runPtyAttach({
          client,
          clientKind,
          deviceId,
          workspaceId,
          ptyId,
          socketPath: discovery.socketPath,
          token: discovery.token,
          ...(io.stdin ? { stdin: io.stdin } : {}),
          ...(io.signal ? { signal: io.signal } : {}),
          writeOut(chunk) {
            io.stdout(chunk);
          },
        });
        if (ndjson) {
          io.stdout(formatOutput(result, true));
        }
        return true;
      }
      const workspaceId = parseFlag(rest, "--workspace");
      if (!workspaceId) throw new Error("Missing --workspace <id>");
      if (sub === "open") {
        const projectId = parseFlag(rest, "--project");
        const runId = parseFlag(rest, "--run");
        const owner = (parseFlag(rest, "--owner") ?? "human") as PtyOwner;
        const cols = parseIntFlag(rest, "--cols", 120) ?? 120;
        const rows = parseIntFlag(rest, "--rows", 32) ?? 32;
        if (!projectId) {
          throw new Error(
            "Usage: kipivo pty open --workspace <id> --project <id> [--cols 120 --rows 32]",
          );
        }
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              body: {
                type: "pty.open",
                projectId,
                owner,
                cols,
                rows,
                ...(runId ? { runId } : {}),
              },
            }),
          ),
        );
        return true;
      }
      const ptyId = parseFlag(rest, "--pty") ?? rest[1];
      if (!ptyId) throw new Error(`Usage: kipivo pty ${sub ?? "<subcommand>"} --pty <ptyId>`);
      if (sub === "write") {
        const text = parseFlag(rest, "--data");
        if (text === undefined) throw new Error("Missing --data <text>");
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              body: {
                type: "pty.write",
                ptyId,
                dataBase64: Buffer.from(text, "utf8").toString("base64"),
              },
            }),
          ),
        );
        return true;
      }
      if (sub === "resize") {
        const cols = parseIntFlag(rest, "--cols", 120) ?? 120;
        const rows = parseIntFlag(rest, "--rows", 32) ?? 32;
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              body: { type: "pty.resize", ptyId, cols, rows },
            }),
          ),
        );
        return true;
      }
      if (sub === "signal") {
        const signal = (parseFlag(rest, "--signal") ?? "SIGINT") as PtySignal;
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              body: { type: "pty.signal", ptyId, signal },
            }),
          ),
        );
        return true;
      }
      if (sub === "close") {
        print(
          await client.commands.execute(
            buildEnvelope({
              clientKind,
              deviceId,
              workspaceId,
              body: { type: "pty.close", ptyId },
            }),
          ),
        );
        return true;
      }
      throw new Error("Usage: kipivo pty <open|write|resize|signal|snapshot|attach|close> ...");
    }
    default:
      return false;
  }
}
