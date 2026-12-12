import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

function bundledRunner(): string | undefined {
  const bin = process.platform === "win32" ? "kipivod.exe" : "kipivod";
  return ["../", "../../../../target/debug/"]
    .map((dir) => fileURLToPath(new URL(dir + bin, import.meta.url)))
    .find((candidate) => existsSync(candidate));
}

export interface ServeCommandOptions {
  stateDir?: string;
  runnerBinaryPath?: string;
  projectRootForSkills?: string;
}

export async function runServeCommand(options: ServeCommandOptions = {}): Promise<void> {
  const { startDaemon } = await import("@kipivo/daemon");
  const runnerBinaryPath = options.runnerBinaryPath ?? bundledRunner();
  const daemon = await startDaemon({
    ...options,
    ...(runnerBinaryPath ? { runnerBinaryPath } : {}),
  });
  console.log(
    JSON.stringify({
      status: "listening",
      pid: daemon.info.pid,
      hostId: daemon.info.hostId,
      socketPath: daemon.info.socketPath,
      version: daemon.info.version,
    }),
  );

  const handleSignal = async (signal: string) => {
    await daemon.stop(`signal ${signal}`);
    process.exit(0);
  };

  process.once("SIGINT", () => {
    void handleSignal("SIGINT");
  });
  process.once("SIGTERM", () => {
    void handleSignal("SIGTERM");
  });
}

export async function runDaemonServiceCommand(options: {
  action: "install" | "uninstall";
  stateDir: string;
  kipivoBinPath?: string;
  runnerBinaryPath?: string;
}): Promise<Record<string, unknown>> {
  const { installDaemonServiceFile, uninstallDaemonServiceFile } = await import("@kipivo/daemon");
  if (options.action === "install") {
    const spec = installDaemonServiceFile({
      kipivoBinPath: options.kipivoBinPath ?? "kipivo",
      stateDir: options.stateDir,
      ...(options.runnerBinaryPath ? { runnerBinaryPath: options.runnerBinaryPath } : {}),
    });
    return {
      ok: true,
      action: "install",
      platform: spec.platform,
      unitPath: spec.unitPath,
      enableHint: spec.enableHint,
    };
  }
  const removed = uninstallDaemonServiceFile({ stateDir: options.stateDir });
  return {
    ok: true,
    action: "uninstall",
    unitPath: removed.unitPath,
    removed: removed.removed,
  };
}
