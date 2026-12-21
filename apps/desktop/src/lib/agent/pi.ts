import {
  cancelGrace,
  interactiveProvider,
  openInteractive,
  promptTimeout,
  startTimeout,
} from "./interactive.ts";
import { piReply } from "./pi-messages.ts";
import { isRecord, parseRecord } from "./records.ts";
import type { Provider } from "./session.ts";
import type { Transport } from "./transport.ts";

type Run = {
  record(value: Record<string, unknown>): void;
  finish(error?: string): void;
};

// Pi correlates command responses by ID. Session events have no ID, so the
// session manager keeps the channel exclusive until Pi reports agent_settled.
function connect(transport: Transport) {
  let sequence = 0;
  let hasHistory = false;
  let retryable = false;
  let current: Run | undefined;
  const child = openInteractive(transport, "pi", {
    line(line) {
      const value = parseRecord(line);
      if (!value || typeof value.type !== "string" || value.type === "extension_ui_request")
        throw "PI_FAILED";
      current?.record(value);
    },
    closed: (code) => current?.finish(code),
  });

  const send: Provider["send"] = (prompt, receive) => {
    if (child.failure) throw "PI_DISCONNECTED";
    const promptId = String(++sequence);
    const abortId = String(++sequence);
    const reply = piReply(receive);
    let phase: "opening" | "sent" | "accepted" = "opening";
    let abort: "requested" | "acknowledged" | undefined;
    let aborted: boolean | undefined;
    let timer = setTimeout(() => child.disconnect("PI_TIMEOUT"), startTimeout);
    let complete!: (error?: string) => void;
    const finished = new Promise<string | undefined>((resolve) => {
      complete = resolve;
    }).then(async (error) => {
      if (child.failure) {
        try {
          await child.close();
          retryable =
            !hasHistory &&
            ["PI_UNAVAILABLE", "PI_START_FAILED", "PI_PROMPT_FAILED"].includes(child.failure);
        } catch {
          // Keep ownership so an explicit reset can retry the failed stop.
        }
      }
      if (error) throw error;
    });

    function finish(error?: string) {
      if (current !== run) return;
      current = undefined;
      clearTimeout(timer);
      complete(error);
    }

    function write(command: { type: "prompt"; message: string } | { type: "abort" }) {
      const id = command.type === "prompt" ? promptId : abortId;
      void child.write(JSON.stringify({ id, ...command })).catch(() => {
        if (current === run) child.disconnect(abort ? "STOPPED" : "PI_FAILED");
      });
    }

    function record(value: Record<string, unknown>) {
      if (phase === "opening") return;
      if (value.type === "response") {
        const { command, id, success } = value;
        if (command === "parse") throw "PI_FAILED";
        if (id === promptId && phase === "sent") {
          if (command !== "prompt" || typeof success !== "boolean") throw "PI_FAILED";
          if (!success) {
            const reason = abort ? "STOPPED" : "PI_PROMPT_FAILED";
            return hasHistory ? finish(reason) : child.disconnect(reason);
          }
          const { data } = value;
          if (isRecord(data) && data.disposition === "handled") return finish("REPLY_INCOMPLETE");
          phase = "accepted";
          hasHistory = true;
          if (abort) write({ type: "abort" });
          else {
            clearTimeout(timer);
            timer = setTimeout(() => child.disconnect("PI_TIMEOUT"), promptTimeout);
          }
        } else if (id === abortId && abort === "requested" && phase === "accepted") {
          if (command !== "abort" || success !== true) return child.disconnect("STOPPED");
          abort = "acknowledged";
        } else return;
      } else if (value.type === "agent_settled") {
        if (typeof value.aborted !== "boolean") throw "PI_FAILED";
        aborted = value.aborted;
      } else {
        if (aborted === undefined) reply.update(value);
        return;
      }
      // A late abort must not race the next prompt. Wait for both the idle
      // event and the command response, in either order.
      if (phase === "accepted" && aborted !== undefined && abort !== "requested")
        finish(aborted ? "STOPPED" : reply.result());
    }

    const run = { record, finish };
    current = run;
    void child.started.then(() => {
      if (current !== run) return;
      phase = "sent";
      write({ type: "prompt", message: prompt });
    });

    async function stop() {
      if (current !== run || abort) return false;
      abort = "requested";
      if (phase === "opening") child.disconnect("STOPPED");
      else {
        clearTimeout(timer);
        timer = setTimeout(() => child.disconnect("STOPPED"), cancelGrace);
        if (phase === "accepted") write({ type: "abort" });
      }
      return true;
    }
    return { finished, stop };
  };
  return {
    send,
    close: child.close,
    get retryable() {
      return retryable;
    },
  };
}

export function createPi(transport: Transport): Provider {
  return interactiveProvider(() => connect(transport));
}
