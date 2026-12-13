import type { PtyOwner, PtySignal } from "@kipivo/protocol/domain";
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

export async function handlePtyCommand(
  rest: readonly string[],
  ctx: ConnectedCliContext,
): Promise<boolean> {
  const { client, clientKind, deviceId, stateDir, hostUrl, ndjson, io, print } = ctx;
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
