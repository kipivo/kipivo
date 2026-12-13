// Deliberately exit without disposing the daemon. All state belongs to the test.
import { startDaemon } from "../../packages/daemon/dist/index.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
if (!process.send) throw Error("Fixture requires IPC");
const [stateDir, runnerBinaryPath, rootPath] = process.argv.slice(2);
const daemon = await startDaemon({ stateDir, runnerBinaryPath, maxConcurrency: 1 });
const ws = daemon.engine.createWorkspace("Restart test");
const project = daemon.engine.registerProject({
  workspaceId: ws.id,
  name: "sample",
  kind: "directory",
  rootPath,
});
function execute(body) {
  const result = daemon.engine.executeCommand({
    v: 1,
    workspaceId: ws.id,
    clientKind: "local",
    deviceId: "fixture",
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    nonce: randomUUID(),
    commandId: randomUUID(),
    body,
  });
  if (!result.ok) throw Error(result.code);
  return result.data;
}
const { ptyId } = execute({
  type: "pty.open",
  projectId: project.id,
  owner: "human",
  cols: 80,
  rows: 24,
  command: [
    "/bin/sh",
    "-c",
    'printf "terminal_%s\\n" "$$"; read -r answer; printf "resumed_%s_%s\\n" "$$" "$answer"; sleep 30',
  ],
});
await daemon.engine.flushOutbox();
let marker;
for (let i = 0; i < 100 && !marker; i++) {
  execute({ type: "pty.snapshot", ptyId });
  await daemon.engine.flushOutbox();
  marker = daemon.engine.getLatestPtySnapshot(ptyId)?.screenText.match(/terminal_(\d+)/)?.[1];
  if (!marker) await delay(20);
}
if (!marker) throw Error("No terminal marker");
// Leave one accepted receipt in the "dispatched" crash window.
const mark = daemon.storage.markOutboxStatus.bind(daemon.storage);
daemon.storage.markOutboxStatus = (id, status, at) => {
  if (status !== "acked") mark(id, status, at);
};
execute({ type: "pty.snapshot", ptyId });
await daemon.engine.flushOutbox();
if (daemon.storage.getDiagnosticStats().outboxByStatus.dispatched !== 1)
  throw Error("missing crash window");
const { taskId } = execute({ type: "task.create", projectId: project.id, prompt: "Fixture" });
const { runId } = execute({ type: "run.start", taskId, mode: "worktree_only" });
process.on("message", () => process.exit(73));
process.send({ workspaceId: ws.id, ptyId, taskId, runId, marker });
