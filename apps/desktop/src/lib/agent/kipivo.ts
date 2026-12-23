import { fail } from "./errors.js";
import { createTurnLifecycle, openInteractive } from "./interactive.js";
import { parseRecord } from "./records.js";
import type { ChatAccess, Provider, Receive, Turn } from "./session.js";
import { activity } from "./steps.js";
import type { Transport } from "./transport.js";

type Request = { type: "prompt"; text: string; provider: string } | { type: "compact" };

let revision = 0;
export function invalidateKipivo() {
  revision++;
}
if (import.meta.hot) import.meta.hot.on("kipivo:agent-updated", invalidateKipivo);

function connect(transport: Transport, access: ChatAccess) {
  let id = 0;
  let active:
    | { finish: (reason?: string) => void; record(value: Record<string, unknown>): void }
    | undefined;
  const child = openInteractive(
    transport,
    { kind: "kipivo", access },
    {
      closed: (reason) => active?.finish(reason),
      line(line) {
        const value = parseRecord(line);
        if (!value) fail("KIPIVO_FAILED");
        if (value.id === id) active?.record(value);
      },
    },
  );

  function run(request: Request, receive: Receive): Turn {
    if (active) fail("CHAT_BUSY");
    if (child.failure) fail("KIPIVO_DISCONNECTED");
    const current = ++id;
    const steps = activity(receive);
    const completion = Promise.withResolvers<void>();
    let sent = false;
    let stopping = false;
    let visible = false;
    const lifecycle = createTurnLifecycle(
      () => child.disconnect("KIPIVO_TIMEOUT"),
      () => child.disconnect("STOPPED"),
    );
    function finish(reason?: string) {
      if (id !== current || !active) return;
      active = undefined;
      lifecycle.clear();
      if (reason) completion.reject(reason);
      else completion.resolve();
    }

    function record(value: Record<string, unknown>) {
      switch (value.type) {
        case "done": {
          const error = value.error;
          if (error === undefined)
            return finish(request.type === "prompt" && !visible ? "REPLY_INCOMPLETE" : undefined);
          if (
            error === "STOPPED" ||
            error === "KIPIVO_CONFIG" ||
            error === "KIPIVO_LIMIT" ||
            error === "KIPIVO_COMPACTION_FAILED" ||
            error === "REPLY_INCOMPLETE" ||
            error === "KIPIVO_FAILED"
          )
            return finish(error);
          break;
        }
        case "usage": {
          const { used, window, estimated, compactions, canCompact } = value;
          if (
            typeof used === "number" &&
            Number.isSafeInteger(used) &&
            used >= 0 &&
            typeof window === "number" &&
            Number.isSafeInteger(window) &&
            window > 0 &&
            typeof estimated === "boolean" &&
            typeof compactions === "number" &&
            Number.isSafeInteger(compactions) &&
            compactions >= 0 &&
            typeof canCompact === "boolean"
          )
            return receive({
              type: "usage",
              usage: { used, window, estimated, compactions, canCompact },
            });
          break;
        }
        case "step": {
          const { sequence, kind, status } = value;
          if (
            request.type !== "prompt" ||
            typeof sequence !== "number" ||
            !Number.isSafeInteger(sequence) ||
            sequence <= 0 ||
            (kind !== "read" &&
              kind !== "list" &&
              kind !== "edit" &&
              kind !== "tool" &&
              kind !== "search" &&
              kind !== "browser") ||
            (status !== "running" && status !== "succeeded" && status !== "failed")
          )
            break;
          return steps.update(String(sequence), status, { kind });
        }
        case "working":
        case "compacting":
          return receive({ type: value.type });
        case "message":
        case "delta":
        case "replace":
          if (request.type !== "prompt" || typeof value.text !== "string") break;
          if (!lifecycle.addSize(value.text.length)) fail("EVENT_TOO_LARGE");
          visible ||= !!value.text.trim();
          return receive({ type: value.type, text: value.text });
      }
      fail("KIPIVO_FAILED");
    }
    active = { finish, record };
    void child.started.then(async () => {
      if (current !== id || !active) return;
      lifecycle.armPrompt();
      sent = true;
      try {
        await child.write(JSON.stringify({ id: current, ...request }));
      } catch {
        if (active && current === id) child.disconnect("KIPIVO_FAILED");
      }
    });
    async function stop() {
      if (!active || current !== id || stopping) return false;
      stopping = true;
      if (!sent) child.disconnect("STOPPED");
      else {
        lifecycle.armCancel();
        try {
          await child.write(JSON.stringify({ id: current, type: "abort" }));
        } catch {
          if (active && current === id) child.disconnect("STOPPED");
        }
      }
      return true;
    }
    return { finished: completion.promise, stop };
  }
  return {
    run,
    access,
    revision,
    close: child.close,
    get failed() {
      return !!child.failure;
    },
  };
}

export function createKipivo(transport: Transport): Provider {
  let peer: ReturnType<typeof connect> | undefined;
  let hasHistory = false;
  return {
    get stale() {
      return !!peer && peer.revision !== revision;
    },
    send(text, receive, { access = "readOnly", selection } = {}) {
      const provider = selection?.model.connectionId;
      if (!provider) fail("KIPIVO_CONFIG");
      if (!peer || (peer.failed && !hasHistory)) peer = connect(transport, access);
      if (peer.access !== access) fail("ACCESS_REQUIRED");
      const turn = peer.run({ type: "prompt", text, provider }, receive);
      return {
        ...turn,
        finished: turn.finished.then(() => {
          hasHistory = true;
        }),
      };
    },
    compact(receive) {
      if (!peer || !hasHistory) fail("CHAT_UNAVAILABLE");
      return peer.run({ type: "compact" }, receive);
    },
    async close() {
      await peer?.close();
    },
  };
}
