import { expect, test } from "bun:test";
import { CryptoHasher } from "bun";
import { readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localFsStorage } from "../src/storage/adapter";
import { FixtureRunner, harness, login, scenario, testOrigin } from "./harness";

test("files stream through private storage and stay scoped to their workspace owner", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kipivo-files-test-"));
  const app = await harness({ storage: { adapter: localFsStorage(directory), limit: 64 } });
  try {
    const [owner, other] = await Promise.all([login(app.url), login(app.url)]);
    const uploadUrl = new URL(`/api/files/${owner.workspace.id}`, app.url);
    const headers = {
      cookie: owner.cookie,
      origin: testOrigin,
      "content-type": "text/plain; charset=utf-8",
      "x-kipivo-filename": encodeURIComponent("../目录/出力.log"),
    };
    const body = "fixture output\n";
    const put = (overrides: Record<string, string> = {}, input = body) =>
      fetch(uploadUrl, { method: "POST", body: input, headers: { ...headers, ...overrides } });
    expect((await put({ cookie: other.cookie })).status).toBe(404);
    expect((await put({ origin: "https://untrusted.example" })).status).toBe(403);
    for (const type of ["text/html", "image/svg+xml"]) {
      expect((await put({ "content-type": type })).status).toBe(415);
    }
    expect((await put({}, "x".repeat(65))).status).toBe(413);
    const oversizedStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(33));
        controller.enqueue(new Uint8Array(33));
        controller.close();
      },
    });
    expect(
      (await fetch(uploadUrl, { method: "POST", headers, body: oversizedStream })).status,
    ).toBe(413);
    expect(await readdir(directory)).toEqual([]);

    const response = await put();
    expect(response.status).toBe(201);
    const metadata = await response.json();
    expect(metadata).toEqual({
      id: expect.any(String),
      filename: "出力.log",
      mimeType: "text/plain",
      sizeBytes: new TextEncoder().encode(body).byteLength,
      sha256: new CryptoHasher("sha256").update(body).digest("hex"),
      kind: "attachment",
    });
    expect(await readdir(directory)).toEqual([metadata.id]);
    const url = new URL(`/api/files/${metadata.id}`, app.url);
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { cookie: other.cookie } })).status).toBe(404);
    const download = await fetch(url, { headers: { cookie: owner.cookie } });
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toBe(
      "attachment; filename*=UTF-8''%E5%87%BA%E5%8A%9B.log",
    );
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    expect(download.headers.get("cache-control")).toBe("private, no-store");
    expect(download.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(await download.text()).toBe(body);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("only the assigned runner can access attached files and upload run artifacts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kipivo-run-files-"));
  const app = await harness({ storage: { adapter: localFsStorage(directory) } });
  const url = (path: string) => new URL(path, app.url);
  try {
    const owner = await scenario(app.url);
    const other = await scenario(app.url);
    const upload = async (actor: typeof owner, body: string) => {
      const response = await fetch(url(`/api/files/${actor.workspace.id}`), {
        method: "POST",
        body,
        headers: {
          cookie: actor.cookie,
          "content-type": "text/plain",
          "x-kipivo-filename": "notes.txt",
        },
      });
      expect(response.status).toBe(201);
      return (await response.json()).id as string;
    };
    const attachment = await upload(owner, "run input");
    const unrelated = await upload(owner, "unrelated input");
    const outside = await upload(other, "other tenant");
    const metadata = await fetch(url(`/api/files/${attachment}/meta`), {
      headers: { cookie: owner.cookie },
    });
    expect(await metadata.json()).toMatchObject({ filename: "notes.txt", mimeType: "text/plain" });
    expect(
      (await fetch(url(`/api/files/${attachment}/meta`), { headers: { cookie: other.cookie } }))
        .status,
    ).toBe(404);
    const task = (fileIds: string[]) =>
      owner.client.tasks.create({
        projectId: owner.project.id,
        title: "Input",
        prompt: "Use the attachment",
        fileIds,
      });
    await expect(task([outside])).rejects.toMatchObject({ code: "NOT_FOUND" });
    const input = await task([attachment]);
    const runner = new FixtureRunner(app.url, owner.headers);
    await runner.ready;
    runner.send("attachmentHello", { active_runs: [] });
    await runner.take("welcome");
    const run = await owner.client.runs.create({ taskId: input.id, executor: "mock" });
    expect(await runner.take("run.start", run.id)).toMatchObject({ attachment_ids: [attachment] });
    const pull = (fileId: string, headers: HeadersInit) =>
      fetch(url(`/api/runner/runs/${run.id}/files/${fileId}`), { headers });
    expect((await pull(attachment, { cookie: owner.cookie })).status).toBe(401);
    expect((await pull(attachment, other.headers)).status).toBe(404);
    expect((await pull(unrelated, owner.headers)).status).toBe(404);
    expect(await (await pull(attachment, owner.headers)).text()).toBe("run input");

    const pushArtifact = (headers: HeadersInit) =>
      fetch(url(`/api/runner/runs/${run.id}/artifacts/diff`), {
        method: "POST",
        body: "full diff\n".repeat(180_000),
        headers: { ...headers, "content-type": "text/x-diff" },
      });
    expect((await pushArtifact(owner.headers)).status).toBe(404);
    runner.send("accepted", { run_id: run.id });
    await owner.waitStatus(run.id, "running");
    expect((await pushArtifact(other.headers)).status).toBe(404);
    const result = await pushArtifact(owner.headers);
    expect(result.status).toBe(201);
    const artifact = await result.json();
    expect(await (await pushArtifact(owner.headers)).json()).toEqual(artifact);
    runner.send("artifactWithFile", { run_id: run.id, file_id: attachment });
    runner.send("runner_ping");
    await runner.take("pong");
    expect(await owner.client.runs.listArtifacts({ runId: run.id })).toEqual([]);
    runner.send("artifactWithFile", { run_id: run.id, file_id: artifact.id });
    runner.send("checks", { run_id: run.id });
    runner.send("finished", { run_id: run.id });
    await owner.waitStatus(run.id, "awaiting_review");
    expect(await owner.client.runs.listArtifacts({ runId: run.id })).toContainEqual(
      expect.objectContaining({ kind: "diff", fileId: artifact.id, truncated: true }),
    );
    expect((await pull(attachment, owner.headers)).status).toBe(404);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
