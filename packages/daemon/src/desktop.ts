import { profileDirectory } from "@kipivo/agent/local";
import { ownerSchema } from "@kipivo/protocol/tasks";
import { serve, stopOrphan } from "./index.ts";

// The native host supplies a fixed profile directory, never a script or argument
// selected by the WebView. Only the bundled entry accepts this invocation.
async function main() {
  const [, , mode, root, option] = process.argv;
  if (mode !== "service") throw new Error();
  const profile = root === profileDirectory("dev") ? "dev" : "prod";
  if (root !== profileDirectory(profile)) throw new Error();
  if (option === "--stop-orphan") {
    let owner = "";
    for await (const chunk of process.stdin) {
      owner += chunk;
      if (owner.length > 64) throw new Error();
    }
    const reply = await stopOrphan(profile, ownerSchema.parse(owner));
    process.stdout.write(JSON.stringify(reply));
    return;
  }
  if (option !== undefined && option !== "--recover") throw new Error();
  await serve(profile, option === "--recover");
}

void main().catch(() => {
  process.exitCode = 1;
});
