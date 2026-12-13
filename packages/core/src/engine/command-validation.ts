import type { CommandEnvelope } from "@kipivo/protocol/client";
import type { CommandResult, EngineContext } from "./types.js";
export function commandDigest(ctx: EngineContext, envelope: CommandEnvelope) {
  return ctx.hash.sha256Hex(
    JSON.stringify(
      [
        envelope.workspaceId,
        envelope.deviceId,
        envelope.clientKind,
        envelope.expectedVersion,
        envelope.body,
      ],
      (_key, value: unknown) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
          : value,
    ),
  );
}
export function validateCommand(
  ctx: EngineContext,
  envelope: CommandEnvelope,
  { digest, nowMs }: { digest: string; nowMs: number },
): CommandResult | undefined {
  const existingReceipt = ctx.storage.receipts.get(envelope.commandId);
  if (existingReceipt) {
    const { digest: recorded, result: parsed } = JSON.parse(existingReceipt.resultJson) as {
      digest: string;
      result: CommandResult;
    };
    if (digest !== recorded)
      return {
        ok: false,
        commandId: envelope.commandId,
        code: "REPLAY_DETECTED",
        message: "Command ID already bound to a different request",
      };
    return parsed.ok ? { ...parsed, replayed: true } : parsed;
  }

  if (Date.parse(envelope.expiresAt) < nowMs) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "COMMAND_EXPIRED",
      message: "Command has expired before acceptance",
    };
  }

  if (
    ctx.storage.receipts.hasDeviceNonce({
      deviceId: envelope.deviceId,
      nonce: envelope.nonce,
    })
  ) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "REPLAY_DETECTED",
      message: "Duplicate nonce for device",
    };
  }

  if (
    envelope.clientKind === "remote" &&
    (envelope.body.type === "pty.write" || envelope.body.type === "pty.signal")
  ) {
    return {
      ok: false,
      commandId: envelope.commandId,
      code: "UNAUTHORIZED_SCOPE",
      message: "Remote clients require explicit pty:write grant for interactive PTY input",
    };
  }
}
