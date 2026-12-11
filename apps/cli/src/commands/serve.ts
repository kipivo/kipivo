export interface ServeCommandOptions {
  stateDir?: string;
  runnerBinaryPath?: string;
  projectRootForSkills?: string;
}

export async function runServeCommand(options: ServeCommandOptions = {}): Promise<void> {
  const { startDaemon } = await import("@kipivo/daemon");
  const daemon = await startDaemon(options);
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
