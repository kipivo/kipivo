import { createInterface } from "node:readline";
import { openReadOnlyChat, type Failure, type Profile, type Update } from "@kipivo/agent/local";
import { maxPrompt } from "@kipivo/client/tasks";
import { label, printable, readInput } from "./io.js";

type Selection = { profile: Profile; id: string; name: string; project: string };
const commands = "/new  /usage  /compact  /exit  ·  Ctrl+C stops the current reply";
const failures: Record<Failure, string> = {
  STOPPED: "Stopped.",
  KIPIVO_FAILED: "Model request failed. Check the connection and model.",
  KIPIVO_LIMIT: "The agent reached the request limit.",
  KIPIVO_COMPACTION_FAILED: "Could not compact the conversation.",
  REPLY_INCOMPLETE: "The reply was incomplete.",
};

async function once(selection: Selection) {
  const question = await readInput(maxPrompt);
  let answer = "";
  const session = await openReadOnlyChat(selection, (event) => {
    if (event.type === "message" || event.type === "replace") answer = event.text;
    if (event.type === "delta") answer += event.text;
  });
  const stop = () => session.abort();
  process.on("SIGINT", stop);
  try {
    const failure = await session.prompt(question);
    if (failure) {
      console.error(failures[failure]);
      return failure === "STOPPED" ? 130 : 1;
    }
    console.log(printable(answer));
    return 0;
  } finally {
    process.off("SIGINT", stop);
  }
}

export async function chat(selection: Selection) {
  if (!process.stdin.isTTY) return once(selection);
  let usage: Extract<Update, { type: "usage" }> | undefined;
  let writing = false;
  function endLine() {
    if (writing) process.stdout.write("\n");
    writing = false;
  }
  function emit(event: Update) {
    if (event.type === "usage") usage = event;
    if (event.type === "step" && event.status === "running") {
      endLine();
      console.error("[" + event.kind + "]");
    }
    if (event.type === "compacting") console.error("Compacting conversation…");
    if (event.type === "message" || event.type === "delta" || event.type === "replace") {
      if (event.type !== "delta") endLine();
      process.stdout.write(printable(event.text));
      writing = true;
    }
  }

  let session = await openReadOnlyChat(selection, emit);
  const input = createInterface({
    input: process.stdin,
    output: process.stderr,
    historySize: 0,
    prompt: "> ",
  });
  let busy = false;
  let closed = false;
  input.once("close", () => {
    closed = true;
  });
  function interrupt() {
    if (busy) session.abort();
    else input.close();
  }
  input.on("SIGINT", interrupt);
  process.on("SIGINT", interrupt);
  console.error(label(selection.name) + " · read-only · project files may be sent to this model.");
  console.error(commands);
  try {
    input.prompt();
    for await (const line of input) {
      const text = line.trim();
      if (text === "/exit") break;
      if (text === "/help") console.error(commands);
      else if (text === "/new") {
        session = await openReadOnlyChat(selection, emit);
        usage = undefined;
        console.error("New conversation.");
      } else if (text === "/usage") {
        if (!usage) console.error("No completed turns.");
        else {
          const { used, window, estimated, compactions } = usage;
          const count = compactions === 1 ? "1 compaction" : compactions + " compactions";
          console.error(`${estimated ? "~" : ""}${used}/${window} tokens · ${count}`);
        }
      } else if (text === "/compact" && !usage?.canCompact) {
        console.error("Complete a turn before compacting.");
      } else if ([...text].length > maxPrompt) {
        console.error(`Use at most ${maxPrompt} characters.`);
      } else if (text) {
        busy = true;
        const failure = await (text === "/compact" ? session.compact() : session.prompt(text));
        busy = false;
        endLine();
        if (failure) console.error(failures[failure]);
        else if (text === "/compact") console.error("Conversation compacted.");
      }
      // Input may have ended while the model was processing a queued line.
      if (!closed) input.prompt();
    }
    return 0;
  } finally {
    process.off("SIGINT", interrupt);
    input.close();
    session.abort();
  }
}
