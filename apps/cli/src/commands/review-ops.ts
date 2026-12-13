import type { SteerMode } from "@kipivo/protocol/client";
import {
  buildEnvelope,
  hasFlag,
  parseFlag,
  parseIntFlag,
  type ConnectedCliContext,
} from "../cli-args.js";

export async function handleReviewCommand(
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, clientKind, deviceId, print } = ctx;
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
