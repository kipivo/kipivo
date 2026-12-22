import { desktopErrorCode } from "@kipivo/i18n/desktop";
import { fail } from "./errors.js";
import type { ChatAccess, Provider } from "./session.js";
import type { Transport } from "./transport.js";

export const startTimeout = 30_000;
export const promptTimeout = 600_000;
export const cancelGrace = 2_000;
export const maxReplyLength = 8 * 1024 * 1024;

// Manages the three turn deadline phases (start -> prompt -> cancel grace) and
// cumulative reply size guard shared by interactive providers.
export function createTurnLifecycle(onTimeout: () => void, onCancel: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleared = false;
  let size = 0;

  function arm(ms: number, handler: () => void) {
    if (cleared) return;
    clearTimeout(timer);
    timer = setTimeout(handler, ms);
  }

  arm(startTimeout, onTimeout);

  return {
    armPrompt: () => arm(promptTimeout, onTimeout),
    armCancel: () => arm(cancelGrace, onCancel),
    clear() {
      cleared = true;
      clearTimeout(timer);
      timer = undefined;
    },
    addSize(length: number) {
      size += length;
      return size <= maxReplyLength;
    },
  };
}

type Peer = Provider & Required<Pick<Provider, "close">> & { readonly retryable?: boolean };

// Only retry setup on the next explicit send. Never replay a prompt or silently
// replace an established conversation.
export function interactiveProvider(connect: (access: ChatAccess) => Peer): Provider {
  let peer: Peer | undefined;
  return {
    send(prompt, receive, options) {
      if (!peer || peer.retryable) peer = connect(options?.access ?? "readOnly");
      return peer.send(prompt, receive, options);
    },
    async close() {
      await peer?.close();
    },
  };
}

// One process per conversation. Only the provider interprets records on its channel.
export function openInteractive(
  transport: Transport,
  launch: Extract<Parameters<Transport["start"]>[0], { kind: "external" | "pi" | "kipivo" }>,
  sink: { line(line: string): void; closed(code: string): void },
) {
  const fallback = ({ pi: "PI_FAILED", kipivo: "KIPIVO_FAILED", external: "ACP_FAILED" } as const)[
    launch.kind
  ];
  let ready!: (cwd?: string) => void;
  const started = new Promise<string | undefined>((resolve) => {
    ready = resolve;
  });
  let admitted = false;
  let failure: string | undefined;
  let exited = false;
  let stopping: Promise<boolean> | undefined;
  const child = transport.start(launch, (frame) => {
    if (failure) {
      // Native admission may have raced an early stop.
      if (frame.type === "ready") void child.stop().catch(() => {});
      return;
    }
    if (frame.type === "ready") {
      if (admitted || !frame.cwd) return disconnect(fallback);
      admitted = true;
      ready(frame.cwd);
      return;
    }
    try {
      sink.line(frame.line);
    } catch (error) {
      disconnect(error === "EVENT_TOO_LARGE" ? error : fallback);
    }
  });

  // Share a pending stop. If IPC fails, an explicit reset can retry it.
  function stopProcess() {
    if (exited) return;
    stopping ??= Promise.resolve()
      .then(() => child.stop())
      .catch(() => {
        stopping = undefined;
        fail("STOP_FAILED");
      });
    return stopping;
  }

  function disconnect(code: string) {
    if (failure) return;
    failure = code;
    ready();
    sink.closed(code);
    void stopProcess()?.catch(() => {});
  }
  function onExit(reason?: unknown) {
    exited = true;
    disconnect(desktopErrorCode(reason, fallback));
  }
  void child.exited.then(onExit, onExit);

  async function close() {
    disconnect("STOPPED");
    await stopProcess();
  }
  return {
    started,
    get failure() {
      return failure;
    },
    write: child.write,
    disconnect,
    close,
  };
}
