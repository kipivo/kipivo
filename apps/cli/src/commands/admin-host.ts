import type { LocalAdminContext } from "./host-admin.js";
import { formatOutput, hasFlag, parseFlag, parseIntFlag } from "../cli-args.js";
import {
  createHostPairingTicket,
  listHostProfiles,
  revokeHostProfile,
  upsertHostProfile,
  useHostProfile,
} from "./local-tools.js";
export async function handleHost({
  rest,
  stateDir,
  relayToken,
  ndjson,
  io,
}: LocalAdminContext): Promise<boolean> {
  const sub = rest[0];
  if (sub === "identity" || sub === "publish") {
    const { linkIdentity, publishBots } = await import("./bot-relay.js");
    if (sub === "identity") {
      io.stdout(formatOutput(await linkIdentity(stateDir, parseFlag(rest, "--label")), ndjson));
      return true;
    }
    const workspaceId = parseFlag(rest, "--workspace"),
      peerId = parseFlag(rest, "--peer-id"),
      peerKey = parseFlag(rest, "--peer-pubkey");
    if (!workspaceId || !peerId || !peerKey)
      throw new Error("host publish requires --workspace, --peer-id and --peer-pubkey");
    await publishBots(
      stateDir,
      {
        workspaceId,
        peerId,
        peerKey,
        allowSource: hasFlag(rest, "--allow-source"),
        allowRun: hasFlag(rest, "--allow-run"),
        allowApproval: hasFlag(rest, "--allow-approval"),
      },
      {
        signal: io.signal ?? new AbortController().signal,
        ready: () => io.stdout(formatOutput({ status: "online", workspaceId }, ndjson)),
      },
    );
    return true;
  }
  if (sub === "pair") {
    const pairHostId = parseFlag(rest, "--host-id");
    const relayUrl = parseFlag(rest, "--relay-url");
    const pubkey = parseFlag(rest, "--pubkey");
    const ttlSeconds = parseIntFlag(rest, "--ttl");
    const ticket = createHostPairingTicket({
      ...(pairHostId ? { hostId: pairHostId } : {}),
      ...(relayUrl ? { relayUrl } : {}),
      ...(pubkey ? { publicKeyBase64: pubkey } : {}),
      ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
    });
    if (ndjson) {
      io.stdout(formatOutput(ticket, true));
    } else {
      io.stdout(
        [
          `Host Pairing Ticket (${ticket.hostId})`,
          `Code:    ${ticket.pairingCode}`,
          `Expires: ${ticket.expiresAt}`,
          `URI:     ${ticket.qrUri}`,
          "",
          ticket.asciiQr,
        ].join("\n"),
      );
    }
    return true;
  }
  if (sub === "add") {
    const addHostId = parseFlag(rest, "--host-id") ?? rest[1];
    const label = parseFlag(rest, "--label") ?? addHostId;
    const url = parseFlag(rest, "--url");
    const pubkey = parseFlag(rest, "--pubkey");
    if (!addHostId || !label || !url || !pubkey) {
      throw new Error(
        "Usage: kipivo host add --host-id <id> --url <relayUrl> --pubkey <b64> [--label <name>]",
      );
    }
    io.stdout(
      formatOutput(
        upsertHostProfile(
          {
            hostId: addHostId,
            label,
            url,
            publicKeyBase64: pubkey,
            ...(relayToken ? { relayToken } : {}),
          },
          stateDir,
        ),
        ndjson,
      ),
    );
    return true;
  }
  if (sub === "list") {
    io.stdout(formatOutput(listHostProfiles(stateDir), ndjson));
    return true;
  }
  if (sub === "use") {
    const targetId = parseFlag(rest, "--host-id") ?? rest[1];
    if (!targetId) throw new Error("Usage: kipivo host use <hostId>");
    io.stdout(formatOutput(useHostProfile(targetId, stateDir), ndjson));
    return true;
  }
  if (sub === "revoke") {
    const targetId = parseFlag(rest, "--host-id") ?? rest[1];
    if (!targetId) throw new Error("Usage: kipivo host revoke <hostId>");
    io.stdout(formatOutput(revokeHostProfile(targetId, stateDir), ndjson));
    return true;
  }
  throw new Error("Usage: kipivo host <identity|publish|pair|add|list|use|revoke> ...");
}
