import { startDaemon } from "../../packages/daemon/dist/index.js";

// Run only as a test subprocess. Exit without calling stop() or any cleanup hooks.
if (!process.send) throw new Error("Missing integration test channel");
const [stateDir, runnerBinaryPath, point] = process.argv.slice(2);
const daemon = await startDaemon({
  stateDir,
  runnerBinaryPath,
  maxConcurrency: 1,
  harness: {
    name: "crash-fixture",
    async runSession(ctx) {
      if (point === "after-claim") process.exit(71);
      if (point === "after-write") {
        const result = await ctx.executeTool({
          toolName: "bash",
          arguments: { cmd: "printf once >> marker.txt" },
        });
        if (result.ok) process.exit(72);
      }
      throw new Error("Missed crash point");
    },
  },
});
daemon.engine.onWorkspaceEvent((event) => {
  if (point === "before-claim" && event.kind === "run.running") process.exit(70);
});
process.send("ready");
