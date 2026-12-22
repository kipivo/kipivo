import { greet } from "@kipivo/client";
import { defaultProfile, label, UsageError } from "./io.ts";

const help = `Kipivo · local agent

  kipivo models
  kipivo models add --name NAME --model MODEL --base-url URL [--context-window TOKENS] [--key-stdin]
  kipivo models remove --id ID
  kipivo chat --project DIR [--model ID|NAME|MODEL]
  kipivo chat --background --project DIR [--model MODEL] [--title TITLE] [--at ISO_DATE]
  kipivo service start|status|stop
  kipivo serve [--recover]
  kipivo tasks add --project DIR [--model MODEL] [--title TITLE] [--at ISO_DATE] [--id UUID]
  kipivo tasks list
  kipivo tasks show|wait|cancel|retry|remove --id UUID

Choose --profile dev or --profile prod. The default is ${defaultProfile}.
Use --key-stdin with a pipe. Keys are stored as plaintext in the local providers file.
Chat reads a single question from a pipe or opens an interactive session.
The selected model may receive messages and files from the project. Access is read-only.
Background tasks keep the instruction and final answer on disk until removed.
Closing a client leaves those tasks running. The CLI uses the guest workspace.`;

async function main(args: string[]) {
  if (!args.length || args[0] === "help" || args.includes("--help") || args.includes("-h")) {
    console.log(help);
    return 0;
  }
  if (!["chat", "models", "serve", "service", "tasks"].includes(args[0]!)) {
    if (defaultProfile === "prod" || args.some((arg) => arg.startsWith("-")))
      throw new UsageError("Unknown command.");
    console.log(greet(label(args.join(" "))));
    return 0;
  }
  // The provider SDK also reads headers, organization and debug options from the shell.
  for (const name of Object.keys(process.env)) {
    if (/^OPENAI_/i.test(name)) delete process.env[name];
  }
  const { run } = await import("./commands.ts");
  return run(args);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  // Do not echo parse errors, provider responses, filesystem paths or user input.
  if (error instanceof UsageError) {
    console.error(error.message + " See --help.");
    process.exitCode = 2;
  } else {
    console.error("Could not complete the operation. Check the project and local model settings.");
    process.exitCode = 1;
  }
}
