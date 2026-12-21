import { isRecord, parseRecord } from "./records.ts";
import type { Provider } from "./session.ts";
import { activity } from "./steps.ts";
import type { Transport } from "./transport.ts";

// Only commit the thread ID after a complete, answered turn and a clean exit.
export function createCodex(transport: Transport): Provider {
  let resume: string | null = null;
  return {
    send(prompt, receive, { access = "readOnly", selection } = {}) {
      const steps = activity(receive);
      let thread: string | undefined;
      let answered = false;
      let completed = false;
      let invalid = false;

      function fail() {
        invalid = true;
        // A transport may report the first frame synchronously during start().
        queueMicrotask(() => void child.stop().catch(() => {}));
      }

      const settings = selection?.model.id
        ? {
            model: { id: selection.model.id, effort: selection.effort, fast: selection.fast },
          }
        : {};
      const child = transport.start(
        { kind: "codex", prompt, resume, access, ...settings },
        (frame) => {
          if (invalid) return;
          if (frame.type !== "stdout" || completed) return fail();
          const record = parseRecord(frame.line);
          if (!record || typeof record.type !== "string") return fail();
          const item = isRecord(record.item) ? record.item : undefined;
          switch (record.type) {
            case "thread.started": {
              const id = record.thread_id;
              if (thread || typeof id !== "string" || !/^[a-f\d][a-f\d-]{0,63}$/i.test(id))
                return fail();
              thread = id;
              break;
            }
            case "item.started":
              if (item) steps.codex(item, false);
              break;
            case "item.completed": {
              if (item?.type !== "agent_message") {
                if (item) steps.codex(item, true);
                break;
              }
              if (typeof item.text !== "string") return fail();
              const text = item.text.trim();
              if (text) {
                answered = true;
                receive({ type: "message", text });
              }
              break;
            }
            case "turn.completed":
              completed = true;
              break;
            case "turn.failed":
              return fail();
          }
        },
      );
      const finished = child.exited.then(
        () => {
          if (invalid || !thread || !answered || !completed) throw "CODEX_FAILED";
          resume = thread;
        },
        (reason: unknown) => {
          throw invalid ? "CODEX_FAILED" : reason;
        },
      );
      return { finished, stop: child.stop };
    },
  };
}
