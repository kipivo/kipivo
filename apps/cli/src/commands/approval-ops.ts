import type { ApprovalDecision, ApprovalScopeGrant } from "@kipivo/protocol/domain";
import { buildEnvelope, parseFlag, parseIntFlag, type ConnectedCliContext } from "../cli-args.js";

export async function handleApprovalCommand(
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, clientKind, deviceId, print } = ctx;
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
