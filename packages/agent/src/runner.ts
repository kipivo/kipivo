import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { createKernel, type Failure, type Update } from "./kernel.js";
import { nativeTools } from "./native-tools.js";
import { connectionFor, settings } from "./providers.js";

function send(id: number, event: Update | { type: "done"; error?: Failure | "KIPIVO_CONFIG" }) {
  process.stdout.write(JSON.stringify({ id, ...event }) + "\n");
}

async function chat(profile: string, access: "readOnly" | "workspaceWrite" | "fullAccess") {
  let active = 0;
  let stopped = false;
  let selected: string | undefined;
  let kernel: ReturnType<typeof createKernel> | undefined;
  const native =
    process.env.KIPIVO_NATIVE_TOOLS === "1"
      ? nativeTools((frame) => process.stdout.write(frame + "\n"))
      : undefined;
  const project = { root: realpathSync(process.cwd()), access, native };

  async function run(
    command: { type: "prompt"; text: string; provider: string } | { type: "compact" },
  ) {
    const id = active;
    try {
      if (command.type === "prompt" && !kernel) {
        const connection = await connectionFor(profile, command.provider);
        selected = command.provider;
        kernel = createKernel(connection, project, (event) => send(active, event));
      }
      if (stopped) return send(id, { type: "done", error: "STOPPED" });
      if (!kernel || (command.type === "prompt" && command.provider !== selected))
        throw new Error();
      const error =
        command.type === "prompt"
          ? await kernel.prompt(command.text).finally(() => native?.close())
          : await kernel.compact();
      send(id, { type: "done", error });
    } catch {
      send(id, { type: "done", error: kernel ? "KIPIVO_FAILED" : "KIPIVO_CONFIG" });
    } finally {
      active = 0;
    }
  }

  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  try {
    for await (const line of input) {
      if (native?.receive(line)) continue;
      const command: unknown = JSON.parse(line);
      if (
        !command ||
        typeof command !== "object" ||
        !("id" in command) ||
        !("type" in command) ||
        typeof command.id !== "number" ||
        !Number.isSafeInteger(command.id) ||
        command.id <= 0
      )
        throw new Error();
      const { type, id } = command;
      if (type === "abort") {
        if (active === id) {
          stopped = true;
          kernel?.abort();
        }
        continue;
      }
      if (active) throw new Error();
      active = id;
      stopped = false;
      if (type === "compact") void run({ type });
      else if (
        type === "prompt" &&
        "text" in command &&
        typeof command.text === "string" &&
        command.text.trim() &&
        [...command.text].length <= 16000 &&
        "provider" in command &&
        typeof command.provider === "string"
      )
        void run({ type, text: command.text, provider: command.provider });
      else throw new Error();
    }
  } finally {
    stopped = true;
    kernel?.abort();
    native?.disconnect();
  }
}

async function main() {
  // The SDK also reads custom headers, organization IDs and debug logging
  // from the shell. This dedicated child only uses the selected local profile.
  for (const name of Object.keys(process.env)) {
    if (/^OPENAI_/i.test(name)) delete process.env[name];
  }
  const [, , mode, profile] = process.argv;
  if (!profile) throw new Error();
  if (mode === "settings") {
    let raw = "";
    for await (const chunk of process.stdin.setEncoding("utf8")) raw += chunk;
    const request = JSON.parse(raw);
    const result =
      request?.type === "devicePreferences" || request?.type === "modelPreference"
        ? (await import("./preferences.js")).preferences(profile, request)
        : await settings(profile, request);
    process.stdout.write(JSON.stringify(result));
    return;
  }
  if (mode !== "readOnly" && mode !== "workspaceWrite" && mode !== "fullAccess") throw new Error();
  await chat(profile, mode);
}

// Never forward malformed input, private configuration or diagnostics.
void main().catch(() => {
  process.exitCode = 1;
  process.stdin.destroy();
});
