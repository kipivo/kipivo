import { expect, test } from "bun:test";
import { FixtureRunner, harness, scenario } from "./harness";

test("directory projects link idempotently without Git and auto-complete runs with diffs", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const first = await actor.device.binding.link({
      kind: "directory",
      name: "scratch-notes",
      localPath: "/tmp/kipivo-scratch-notes",
    });
    expect(first.project).toMatchObject({
      workspaceId: actor.workspace.id,
      kind: "directory",
      name: "scratch-notes",
      repoUrl: null,
      defaultBranch: null,
    });

    const relinked = await actor.device.binding.link({
      kind: "directory",
      localPath: "/tmp/kipivo-scratch-notes",
    });
    expect(relinked.project.id).toBe(first.project.id);

    const second = await actor.device.binding.link({
      kind: "directory",
      localPath: "/tmp/kipivo-other-folder",
    });
    expect(second.project.id).not.toBe(first.project.id);
    expect(second.project.name).toBe("kipivo-other-folder");

    const runner = new FixtureRunner(app.url, actor.headers);
    await runner.hello([], {
      executors: ["mock"],
      max_concurrency: 1,
      cleanup_push: true,
      changed_files: true,
    });

    const task = await actor.client.tasks.create({
      projectId: first.project.id,
      title: "Update notes",
      prompt: "Add a summary line to notes.md",
    });
    const run = await actor.client.runs.create({
      taskId: task.id,
      executor: "mock",
    });

    const startMsg = await runner.take("run.start", run.id);
    expect(startMsg).toMatchObject({
      type: "run.start",
      run_id: run.id,
      project_id: first.project.id,
      executor: "mock",
    });
    expect("base_ref" in startMsg).toBe(false);

    // Reject a Git-style accepted message on a directory project.
    runner.send("accepted", { run_id: run.id, branch: `kipivo/${run.id}` });
    runner.send("runner_ping");
    expect(await runner.next()).toEqual({ type: "pong" });
    expect(await actor.read(run.id)).toMatchObject({ status: "dispatching" });

    // Accept the directory-mode accepted message with null branch and base_sha.
    runner.send("directoryAccepted", { run_id: run.id });
    await actor.waitStatus(run.id, "running");

    runner.send("diff", {
      run_id: run.id,
      content:
        "diff --git a/notes.md b/notes.md\n--- a/notes.md\n+++ b/notes.md\n@@ -1,1 +1,2 @@\n hello\n+world\n",
    });
    runner.send("checks", { run_id: run.id, content: "[]" });

    // Reject a Git-style finished message with a SHA on a directory project.
    runner.send("finished", { run_id: run.id, summary: "Unexpected git sha" });
    runner.send("runner_ping");
    expect(await runner.next()).toEqual({ type: "pong" });
    expect(await actor.read(run.id)).toMatchObject({ status: "running" });

    // Complete directly with head_sha: null even when the diff is non-empty.
    runner.send("directoryFinishedOk", {
      run_id: run.id,
      summary: "Updated notes.md in local folder",
      changed_files: ["notes.md"],
    });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: run.id });

    const completed = await actor.read(run.id);
    expect(completed).toMatchObject({
      status: "completed",
      branch: null,
      baseSha: null,
      headSha: null,
      summary: "Updated notes.md in local folder",
    });
    const runArtifacts = await actor.client.runs.listArtifacts({ runId: run.id });
    expect(runArtifacts.find(({ kind }) => kind === "diff")?.content).toContain("+world");
    expect(runArtifacts.find(({ kind }) => kind === "checks")?.content).toBe("[]");

    await expect(
      actor.client.runs.approve({
        runId: run.id,
        headSha: "a".repeat(40),
        deliveryMode: "squash",
      }),
    ).rejects.toMatchObject({ code: "INVALID_RUN_TRANSITION" });

    const followUp = await actor.client.runs.followUp({
      runId: run.id,
      feedback: "Also add a date header.",
    });
    const followUpStart = await runner.take("run.start", followUp.id);
    expect("base_ref" in followUpStart).toBe(false);
    expect("parent_head_sha" in followUpStart).toBe(false);
    runner.close();
  } finally {
    await app.close();
  }
});
