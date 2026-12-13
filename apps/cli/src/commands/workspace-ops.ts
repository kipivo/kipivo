import { buildEnvelope, parseFlag, type ConnectedCliContext } from "../cli-args.js";
import { handleRunCommand } from "./run-ops.js";
import { handleApprovalCommand } from "./approval-ops.js";
import { handleReviewCommand } from "./review-ops.js";
import { handlePtyCommand } from "./pty-ops.js";

/**
 * Handles core workspace execution commands:
 * workspaces, projects, task, run, approval, review, and pty.
 */
export async function handleWorkspaceOpsCommand(
  command: string,
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  switch (command) {
    case "workspaces":
      return handleWorkspacesCommand(rest, ctx);
    case "projects":
      return handleProjectsCommand(rest, ctx);
    case "task":
      return handleTaskCommand(rest, ctx);
    case "run":
      return handleRunCommand(rest, ctx);
    case "approval":
      return handleApprovalCommand(rest, ctx);
    case "review":
      return handleReviewCommand(rest, ctx);
    case "pty":
      return handlePtyCommand(rest, ctx);
    default:
      return false;
  }
}
export async function handleWorkspacesCommand(
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, print } = ctx;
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
export async function handleProjectsCommand(
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, print } = ctx;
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
export async function handleTaskCommand(
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, clientKind, deviceId, print } = ctx;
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
      throw new Error("Usage: kipivo task create --workspace <id> --project <id> --prompt <text>");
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
