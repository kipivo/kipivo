import {
  cancelGrace,
  interactiveProvider,
  openInteractive,
  promptTimeout,
  startTimeout,
} from "./interactive.ts";
import { piReply } from "./pi-messages.ts";
import { piSettings, type PiSetting } from "./pi-settings.ts";
import { isRecord, parseRecord } from "./records.ts";
import type { ChatAccess, PromptImage, Provider } from "./session.ts";
import type { Transport } from "./transport.ts";

type Run = {
  record(value: Record<string, unknown>): void;
  finish(error?: string): void;
};

// Pi correlates command responses by ID. Session events have no ID, so the
// session manager keeps the channel exclusive until Pi reports agent_settled.
function connect(transport: Transport, access: ChatAccess) {
  let sequence = 0;
  let hasHistory = false;
  let retryable = false;
  const prepare = piSettings();
  let current: Run | undefined;
  const child = openInteractive(
    transport,
    { kind: "pi", access },
    {
      line(line) {
        const value = parseRecord(line);
        if (!value || typeof value.type !== "string" || value.type === "extension_ui_request")
          throw "PI_FAILED";
        current?.record(value);
      },
      closed: (code) => current?.finish(code),
    },
  );

  const send: Provider["send"] = (
    prompt,
    receive,
    { selection, access: requested = "readOnly", image } = {},
  ) => {
    if (requested !== access) throw "ACCESS_REQUIRED";
    if (child.failure) throw "PI_DISCONNECTED";
    const settings = prepare(selection);
    let pending: { id: string; type: PiSetting["type"] } | undefined;
    let promptId: string | undefined;
    let abortId: string | undefined;
    const reply = piReply(receive);
    let phase: "opening" | "selecting" | "sent" | "accepted" = "opening";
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

    function write(
      command:
        | { type: "prompt"; message: string; images?: PromptImage[] }
        | { type: "abort" }
        | PiSetting,
    ) {
      const id = String(++sequence);
      if (command.type === "prompt") promptId = id;
      else if (command.type === "abort") abortId = id;
      else pending = { id, type: command.type };
      void child.write(JSON.stringify({ id, ...command })).catch(() => {
        if (current === run) child.disconnect(abort ? "STOPPED" : "PI_FAILED");
      });
    }

    function advance(data?: unknown) {
      const next = settings.next(data);
      if (abort) return finish("STOPPED");
      if (!next.done) {
        phase = "selecting";
        return write(next.value);
      }
      if (next.value) return finish(next.value);
      phase = "sent";
      write({ type: "prompt", message: prompt, ...(image && { images: [image] }) });
    }

    function record(value: Record<string, unknown>) {
      if (phase === "opening") return;
      if (value.type === "response") {
        const { command, id, success } = value;
        if (command === "parse") throw "PI_FAILED";
        if (phase === "selecting") {
          if (!pending || id !== pending.id) return;
          if (command !== pending.type || typeof success !== "boolean") throw "PI_FAILED";
          pending = undefined;
          if (!success) {
            if (abort) return finish("STOPPED");
            return finish(command === "set_model" ? "PI_PROMPT_FAILED" : "PI_EFFORT_FAILED");
          }
          return advance(value.data);
        }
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
      } else if (phase === "selecting") {
        return;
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
      advance();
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
  return interactiveProvider((access) => connect(transport, access));
}
