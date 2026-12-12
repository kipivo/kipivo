import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import type { CoreRpcClient } from "@kipivo/client";
import type { ClientKind } from "@kipivo/protocol/client";
import { streamLocalUdsEvents } from "../uds-client.js";

export const DETACH_BYTE = 0x1d; // Ctrl-]

export interface PtyAttachOptions {
  client: CoreRpcClient;
  clientKind: ClientKind;
  deviceId: string;
  workspaceId: string;
  ptyId: string;
  socketPath: string;
  token: string;
  stdin?: Readable & { isTTY?: boolean; setRawMode?: (raw: boolean) => void };
  writeOut?: (chunk: string) => void;
  signal?: AbortSignal;
}

function envelope(input: {
  clientKind: ClientKind;
  deviceId: string;
  workspaceId: string;
  body:
    | { type: "pty.write"; ptyId: string; dataBase64: string }
    | { type: "pty.resize"; ptyId: string; cols: number; rows: number };
}) {
  const now = Date.now();
  return {
    v: 1 as const,
    commandId: `cmd_${randomUUID()}`,
    clientKind: input.clientKind,
    deviceId: input.deviceId,
    workspaceId: input.workspaceId,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    nonce: `nonce_${randomUUID()}`,
    body: input.body,
  };
}

/**
 * Interactive raw-TTY pass-through to a live Runner PTY:
 * 1. Renders latest VT snapshot.
 * 2. Streams live `pty.data` / `pty.exited` events over UDS SSE.
 * 3. Forwards keystrokes via `pty.write` and `SIGWINCH` via `pty.resize`.
 * 4. Detaches cleanly on `Ctrl-]` (0x1d) without killing the remote PTY.
 */
export async function runPtyAttach(
  options: PtyAttachOptions,
): Promise<{ detached: boolean; exited: boolean }> {
  const writeOut = options.writeOut ?? ((text: string) => process.stdout.write(text));
  const stdin =
    options.stdin ??
    (process.stdin as Readable & { isTTY?: boolean; setRawMode?: (raw: boolean) => void });

  const snapshot = await options.client.pty.snapshot({ ptyId: options.ptyId });
  if (snapshot?.screenText) {
    writeOut(snapshot.screenText);
  }

  const abortController = new AbortController();
  let detached = false;
  let exited = false;

  const detach = () => {
    if (abortController.signal.aborted) return;
    detached = true;
    abortController.abort();
  };

  if (options.signal) {
    if (options.signal.aborted) {
      return { detached: true, exited: false };
    }
    options.signal.addEventListener("abort", detach, { once: true });
  }

  const wasRaw = Boolean(stdin.isTTY);
  if (stdin.isTTY && typeof stdin.setRawMode === "function") {
    stdin.setRawMode(true);
  }

  const onStdinData = (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    const detachIdx = buf.indexOf(DETACH_BYTE);
    if (detachIdx !== -1) {
      const before = buf.subarray(0, detachIdx);
      if (before.length > 0) {
        void options.client.commands
          .execute(
            envelope({
              clientKind: options.clientKind,
              deviceId: options.deviceId,
              workspaceId: options.workspaceId,
              body: {
                type: "pty.write",
                ptyId: options.ptyId,
                dataBase64: before.toString("base64"),
              },
            }),
          )
          .catch(() => {});
      }
      detach();
      return;
    }

    if (buf.length > 0) {
      void options.client.commands
        .execute(
          envelope({
            clientKind: options.clientKind,
            deviceId: options.deviceId,
            workspaceId: options.workspaceId,
            body: {
              type: "pty.write",
              ptyId: options.ptyId,
              dataBase64: buf.toString("base64"),
            },
          }),
        )
        .catch(() => {});
    }
  };

  const onResize = () => {
    const cols = process.stdout.columns ?? 120;
    const rows = process.stdout.rows ?? 32;
    void options.client.commands
      .execute(
        envelope({
          clientKind: options.clientKind,
          deviceId: options.deviceId,
          workspaceId: options.workspaceId,
          body: { type: "pty.resize", ptyId: options.ptyId, cols, rows },
        }),
      )
      .catch(() => {});
  };

  stdin.on("data", onStdinData);
  process.on("SIGWINCH", onResize);

  try {
    await streamLocalUdsEvents({
      socketPath: options.socketPath,
      token: options.token,
      workspaceId: options.workspaceId,
      afterSeq: 0,
      signal: abortController.signal,
      onEvent(event) {
        const type = event.type;
        const payload = (event.payload ?? {}) as Record<string, unknown>;
        if (type === "pty.data" && payload.ptyId === options.ptyId) {
          if (typeof payload.dataBase64 === "string") {
            writeOut(Buffer.from(payload.dataBase64, "base64").toString("utf8"));
          } else if (typeof payload.data === "string") {
            writeOut(payload.data);
          }
        } else if (type === "pty.exited" && payload.ptyId === options.ptyId) {
          exited = true;
          abortController.abort();
        }
      },
    });
  } finally {
    stdin.off("data", onStdinData);
    process.off("SIGWINCH", onResize);
    if (wasRaw && typeof stdin.setRawMode === "function") {
      stdin.setRawMode(false);
    }
  }

  return { detached, exited };
}
