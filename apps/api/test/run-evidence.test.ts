import { expect, test } from "bun:test";
import { capabilities, maxPreviewAssetBytes } from "@kipivo/protocol";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { eq } from "drizzle-orm";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotRuntime, BotTurnHooks, BotTurnInput } from "@kipivo/agent-runtime";
import { files } from "@kipivo/db/schema";
import { localFsStorage } from "../src/storage/adapter";
import { purgeExpiredFiles } from "../src/storage/maintenance";
import { FixtureRunner, harness, scenario, waitFor } from "./harness";

type Actor = Awaited<ReturnType<typeof scenario>>;
const evidenceCapabilities = capabilities.parse({
  ...fixtures.evidenceHello.message.capabilities,
  max_concurrency: 2,
  checkpoints: true,
});
const headSha = fixtures.finishedWithTimings.message.head_sha;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMqwAAAAASUVORK5CYII=",
  "base64",
);

async function start(s: Actor, runner: FixtureRunner) {
  const run = await s.create();
  await runner.take("run.start", run.id);
  runner.send("accepted", { run_id: run.id });
  return s.waitStatus(run.id, "running");
}

function finish(runner: FixtureRunner, runId: string, diff?: string) {
  runner.send("diff", { run_id: runId, ...(diff === undefined ? {} : { content: diff }) });
  runner.send("checks", { run_id: runId });
  runner.send("finishedWithTimings", { run_id: runId });
}

test("private visual previews enforce the per-Run scope, file caps and expiry while raw logs and timings remain reviewable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kipivo-visual-evidence-"));
  const adapter = localFsStorage(directory);
  const app = await harness({ storage: { adapter }, sweepMs: 10_000 });
  const url = (path: string) => new URL(path, app.url);
  try {
    const [s, outsider] = await Promise.all([scenario(app.url), scenario(app.url)]);
    const runner = new FixtureRunner(app.url, s.headers);
    await runner.hello([], evidenceCapabilities);
    const [run, parallel] = await Promise.all([start(s, runner), start(s, runner)]);
    const pushImage = (
      runId: string,
      body: BodyInit = png,
      headers: Record<string, string> = s.headers,
      mimeType = "image/png",
    ) =>
      fetch(url(`/api/runner/runs/${runId}/preview-assets`), {
        method: "POST",
        body,
        headers: { ...headers, "content-type": mimeType, "x-kipivo-filename": "screen.png" },
      });
    const imageId = async (runId: string) => {
      const response = await pushImage(runId);
      expect(response.status).toBe(201);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      return (await response.json()).id as string;
    };
    expect((await pushImage(run.id, png, outsider.headers)).status).toBe(404);
    expect((await pushImage(run.id, "<svg/>")).status).toBe(415);
    expect((await pushImage(run.id, png, s.headers, "image/gif")).status).toBe(415);
    expect((await pushImage(run.id, new Uint8Array(maxPreviewAssetBytes + 1))).status).toBe(413);
    const [before, after, unrelated] = await Promise.all([
      imageId(run.id),
      imageId(run.id),
      imageId(parallel.id),
    ]);
    expect(before).not.toBe(after);
    const [first, second] = await app.db.select().from(files).where(eq(files.runId, run.id));
    for (const row of [first, second]) {
      expect(row).toMatchObject({ kind: "preview_asset", artifactKind: null, runId: run.id });
      expect(row?.expiresAt?.getTime()).toBeGreaterThan(Date.now());
    }
    const manifest = (afterFileId: string) =>
      JSON.stringify({
        items: [{ label: "Dashboard", beforeFileId: before.toUpperCase(), afterFileId }],
      });
    runner.send("visualPreview", { run_id: run.id, content: manifest(unrelated) });
    runner.send("runner_ping");
    await runner.take("pong");
    expect(await s.client.runs.listArtifacts({ runId: run.id })).toEqual([]);
    runner.send("visualPreview", { run_id: run.id, content: manifest(after) });

    const raw = await fetch(url(`/api/runner/runs/${run.id}/artifacts/raw_log`), {
      method: "POST",
      body: "complete fixture output\n",
      headers: { ...s.headers, "content-type": "text/plain", "x-kipivo-filename": "run.log" },
    });
    expect(raw.status).toBe(201);
    const rawFile = (await raw.json()).id as string;
    runner.send("rawTerminalLog", { run_id: run.id, file_id: rawFile, truncated: true });
    runner.send("runner_ping");
    await runner.take("pong");
    const list = () => s.client.runs.listArtifacts({ runId: run.id });
    expect(await list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "visual_preview", content: manifest(after), fileId: null }),
        expect.objectContaining({ kind: "raw_log", fileId: rawFile, truncated: true }),
      ]),
    );

    const extra = await Promise.all(Array.from({ length: 9 }, () => pushImage(run.id)));
    expect(extra.map(({ status }) => status).sort()).toEqual([...Array(8).fill(201), 409]);
    const previewRows = (await app.db.select().from(files).where(eq(files.runId, run.id))).filter(
      ({ kind }) => kind === "preview_asset",
    );
    expect(previewRows).toHaveLength(10);
    expect((await pushImage(run.id)).status).toBe(409);

    const download = (id: string, actor: Actor) =>
      fetch(url(`/api/files/${id}`), {
        headers: { cookie: actor.cookie },
      });
    expect((await download(before, outsider)).status).toBe(404);
    const own = await download(before, s);
    expect(own.status).toBe(200);
    expect(own.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(own.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await own.arrayBuffer())).toEqual(png);
    expect(await (await download(rawFile, s)).text()).toBe("complete fixture output\n");

    await app.db
      .update(files)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(files.id, before));
    await purgeExpiredFiles(app.db, adapter);
    expect((await download(before, s)).status).toBe(404);
    expect(await readdir(directory)).not.toContain(before);
    expect((await list()).find(({ kind }) => kind === "visual_preview")?.content).toBe(
      JSON.stringify({ items: [{ label: "Dashboard", afterFileId: after }] }),
    );

    finish(runner, run.id);
    const review = await s.waitStatus(run.id, "awaiting_review");
    expect(review.timings).toEqual({
      queuedMs: expect.any(Number),
      ...fixtures.finishedWithTimings.message.timings,
    });
    await s.client.runs.approve({ runId: run.id, headSha });
    await runner.take("run.merge", run.id);
    runner.send("mergedWithTimings", { run_id: run.id });
    expect((await s.waitStatus(run.id, "merged")).timings).toEqual({
      ...review.timings,
      mergeMs: 42,
    });
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Reviewer Bots receive only bounded evidence without tools, publish a typed artifact, and never block approval", async () => {
  const release = Promise.withResolvers<void>();
  const fail = Promise.withResolvers<void>();
  const observed: [BotTurnInput, BotTurnHooks][] = [];
  const report = {
    risk: "medium",
    summary: "Check compatibility.",
    security: ["Use workspace ownership."],
    missingTests: ["Test the new route."],
    breakingChanges: [],
  };
  const runtime: BotRuntime = {
    start(input, hooks) {
      const first = observed.push([input, hooks]) === 1;
      return {
        steer: () => false,
        result: first
          ? release.promise.then(() => ({ text: JSON.stringify(report) }))
          : fail.promise.then(() => {
              throw new Error("Mock reviewer failed");
            }),
      };
    },
  };
  const app = await harness({ botRuntime: runtime });
  const subscription = new AbortController();
  try {
    const [s, outsider] = await Promise.all([scenario(app.url), scenario(app.url)]);
    const reviewer = (actor: Actor) =>
      actor.client.bots.create({
        workspaceId: actor.workspace.id,
        name: "Reviewer",
        rolePrompt: "Fixture reviewer.",
        defaultExecutor: "mock",
      });
    const [selected, outside] = await Promise.all([reviewer(s), reviewer(outsider)]);
    await expect(
      s.client.projects.update({ projectId: s.project.id, reviewerBotId: outside.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      await s.client.projects.update({ projectId: s.project.id, reviewerBotId: selected.id }),
    ).toMatchObject({ reviewerBotId: selected.id, mergeStrategy: "squash" });
    const runner = new FixtureRunner(app.url, s.headers);
    await runner.hello([], evidenceCapabilities);
    const run = await start(s, runner);
    finish(runner, run.id, "fixture diff ".repeat(3_000));
    await s.waitStatus(run.id, "awaiting_review");
    const [[input, hooks]] = (await waitFor(
      () => observed,
      (items) => items.length === 1,
      "review start",
    )) as [[BotTurnInput, BotTurnHooks]];
    expect(input.readOnly).toBe(true);
    expect(input.history).toEqual([]);
    expect(input.prompt.length).toBeLessThan(32_000);
    expect(input.prompt).toContain("Diff (truncated)");
    expect(input.prompt).toContain(fixtures.checks.message.content);
    expect(hooks.spawnSubagent).toBeUndefined();
    expect(hooks.mcpCall).toBeUndefined();
    expect(hooks.mcpCatalog).toBeUndefined();
    expect(await hooks.workspaceContext({ query: "secrets" }, input.signal!)).toBe("");
    expect(
      await hooks.dispatchRun(
        {
          idempotencyKey: input.turnId,
          prompt: "Attempt writes",
        },
        input.signal!,
      ),
    ).toEqual({ status: "rejected" });

    runner.send("runner_ping");
    await runner.take("pong");
    const sse = await fetch(new URL(`/sse?topic=run:${run.id}`, app.url), {
      signal: AbortSignal.any([subscription.signal, AbortSignal.timeout(3_000)]),
      headers: { cookie: s.cookie },
    });
    const reader = sse.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(": connected\n\n");
    release.resolve();
    expect(decoder.decode((await reader.read()).value)).toBe(
      `event: invalidate\ndata: run:${run.id}\n\n`,
    );
    await reader.cancel();
    expect(
      (await s.client.runs.listArtifacts({ runId: run.id })).find(
        ({ kind }) => kind === "ai_review",
      ),
    ).toMatchObject({ content: JSON.stringify(report), truncated: false });
    await expect(outsider.client.runs.listArtifacts({ runId: run.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    const another = await start(s, runner);
    finish(runner, another.id);
    await s.waitStatus(another.id, "awaiting_review");
    await waitFor(
      () => observed,
      (items) => items.length === 2,
      "failing reviewer start",
    );
    await s.client.runs.approve({ runId: another.id, headSha });
    await runner.take("run.merge", another.id);
    fail.resolve();
    runner.send("merged", { run_id: another.id });
    await s.waitStatus(another.id, "merged");
    expect(
      (await s.client.runs.listArtifacts({ runId: another.id })).some(
        ({ kind }) => kind === "ai_review",
      ),
    ).toBe(false);
  } finally {
    subscription.abort();
    release.resolve();
    fail.resolve();
    await app.close();
  }
});
