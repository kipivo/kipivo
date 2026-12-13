import type { LocalAdminContext } from "./host-admin.js";
import { formatOutput, parseFlag } from "../cli-args.js";
import { addMcpServer, listMcpServers, removeMcpServer, testMcpServer } from "./local-tools.js";
export async function handleMcp({
  rest,
  stateDir,
  ndjson,
  io,
}: LocalAdminContext): Promise<boolean> {
  const sub = rest[0];
  if (sub === "list") {
    io.stdout(formatOutput(listMcpServers(stateDir), ndjson));
    return true;
  }
  if (sub === "add") {
    const name = parseFlag(rest, "--name") ?? rest[1];
    const transport = (parseFlag(rest, "--transport") ?? "http") as "http" | "stdio";
    const endpoint = parseFlag(rest, "--endpoint");
    const cmd = parseFlag(rest, "--command");
    const rawArgs = parseFlag(rest, "--args");
    if (!name) {
      throw new Error(
        "Usage: kipivo mcp add --name <name> --transport http|stdio [--endpoint <url> | --command <bin>]",
      );
    }
    io.stdout(
      formatOutput(
        addMcpServer(
          {
            name,
            transport,
            ...(endpoint ? { endpoint } : {}),
            ...(cmd ? { command: cmd } : {}),
            ...(rawArgs ? { args: rawArgs.split(" ").filter(Boolean) } : {}),
          },
          stateDir,
        ),
        ndjson,
      ),
    );
    return true;
  }
  if (sub === "remove") {
    const nameOrId = parseFlag(rest, "--name") ?? rest[1];
    if (!nameOrId) throw new Error("Usage: kipivo mcp remove <name|id>");
    io.stdout(formatOutput(removeMcpServer(nameOrId, stateDir), ndjson));
    return true;
  }
  if (sub === "test") {
    const nameOrId = parseFlag(rest, "--name") ?? rest[1];
    if (!nameOrId) throw new Error("Usage: kipivo mcp test <name|id>");
    io.stdout(
      formatOutput(await testMcpServer(nameOrId, stateDir, io.authHooks?.fetchImpl), ndjson),
    );
    return true;
  }
  throw new Error("Usage: kipivo mcp <list|add|remove|test> ...");
}
