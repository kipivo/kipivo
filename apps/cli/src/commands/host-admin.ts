import { CLI_HELP_LINES } from "./cli-help.js";
import os from "node:os";
import path from "node:path";
import { formatOutput, parseFlag, type CliIo } from "../cli-args.js";
import { runnerBinaryFromEnv } from "../env.js";
import { runDoctorCheck } from "./local-tools.js";
import { runDaemonServiceCommand, runServeCommand } from "./serve.js";
import { handleMcp } from "./admin-mcp.js";
import { handleHost } from "./admin-host.js";
import { handleSecrets, handleAuth } from "./admin-account.js";
export interface LocalAdminContext {
  command: string | undefined;
  rest: readonly string[];
  stateDir: string;
  deviceId: string;
  relayToken?: string;
  ndjson: boolean;
  io: CliIo;
}
/**
 * Handles commands that run without opening an active Daemon RPC connection
 * (serve, daemon install/uninstall, auth, doctor, secrets, host, mcp, help).
 * Returns true if the command was handled.
 */
export async function handleLocalAdminCommand(ctx: LocalAdminContext): Promise<boolean> {
  const { command, io } = ctx;
  if (command === "serve") return handleServe(ctx);
  if (command === "daemon") return handleDaemon(ctx);
  if (command === "auth") return handleAuth(ctx);
  if (command === "doctor") return handleDoctor(ctx);
  if (command === "secrets") return handleSecrets(ctx);
  if (command === "host") return handleHost(ctx);
  if (command === "mcp") return handleMcp(ctx);
  if (!command || command === "--help" || command === "-h") {
    io.stdout(CLI_HELP_LINES.join("\n"));
    return true;
  }

  return false;
}

async function handleServe({ rest, stateDir }: LocalAdminContext): Promise<boolean> {
  const runnerBinaryPath = parseFlag(rest, "--runner-bin") ?? runnerBinaryFromEnv();
  const projectRootForSkills = parseFlag(rest, "--project-root");
  await runServeCommand({
    ...(stateDir ? { stateDir } : {}),
    ...(runnerBinaryPath ? { runnerBinaryPath } : {}),
    ...(projectRootForSkills ? { projectRootForSkills } : {}),
  });
  return true;
}
async function handleDaemon({ rest, stateDir, ndjson, io }: LocalAdminContext): Promise<boolean> {
  const sub = rest[0];
  if (sub === "install" || sub === "uninstall") {
    const effectiveStateDir = stateDir ?? path.join(os.homedir(), ".kipivo");
    const kipivoBinPath = parseFlag(rest, "--bin");
    const runnerBinaryPath = parseFlag(rest, "--runner-bin") ?? runnerBinaryFromEnv();
    const result = await runDaemonServiceCommand({
      action: sub,
      stateDir: effectiveStateDir,
      ...(kipivoBinPath ? { kipivoBinPath } : {}),
      ...(runnerBinaryPath ? { runnerBinaryPath } : {}),
    });
    io.stdout(formatOutput(result, ndjson));
    return true;
  }
  throw new Error(
    "Usage: kipivo daemon <install|uninstall> [--state-dir <path>] [--bin <kipivo>] [--runner-bin <kipivod>]",
  );
}
async function handleDoctor({ stateDir, ndjson, io }: LocalAdminContext): Promise<boolean> {
  const report = await runDoctorCheck(stateDir);
  io.stdout(formatOutput(report, ndjson));
  return true;
}
