import { afterAll, beforeAll, expect, test } from "bun:test";
import { canTransition, maxArtifactBytes, runStatus, runEvent } from "@kipivo/protocol";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { eq, sql } from "drizzle-orm";
import { runnerTokens } from "@kipivo/db/schema";
import { truncateArtifact } from "../src/runners/runner-messages";
import { transitionRun } from "../src/runs";
import { FixtureRunner, harness, login, post, rpc, scenario, testOrigin } from "./harness";

let app: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  app = await harness();
}, 15_000);
afterAll(async () => {
  await app?.close();
});
const approvedSha = fixtures.finished.message.head_sha;
const oldSha = fixtures.accepted.message.base_sha;

test("run state machine exhaustively validates legal and illegal transitions and fences updates", async () => {
  const pairs = new Set([
    "queued dispatching",
    "queued cancelled",
    "dispatching queued",
    "dispatching running",
    "dispatching cancelling",
    "running awaiting_review",
    "running completed",
    "running failed",
    "running cancelling",
    "cancelling cancelled",
    "awaiting_review merging",
    "awaiting_review completed",
    "awaiting_review rejected",
    "merging merged",
    "merging awaiting_review",
  ]);
  const s = await scenario(app.url);
  const run = await s.create();
  await app.db.transaction(async (tx) => {
    for (const from of runStatus.options) {
      for (const to of runStatus.options) {
        const legal = pairs.has(`${from} ${to}`);
        expect(canTransition(from, to)).toBe(legal);
        if (!legal)
          await expect(transitionRun(tx, run.id, from, to)).rejects.toThrow(
            "Illegal run transition",
          );
        else if (from !== "queued")
          expect(await transitionRun(tx, run.id, from, to)).toBeUndefined();
      }
    }
    expect((await transitionRun(tx, run.id, "queued", "cancelled"))?.status).toBe("cancelled");
    expect(await transitionRun(tx, run.id, "queued", "dispatching")).toBeUndefined();
  });
});

test("blocks cross-workspace RPC and SSE and reserves binding writes for the owning runner token", async () => {
  const s = await scenario(app.url);
  const other = await scenario(app.url);
  const run = await s.create();
  await expect(other.client.runs.get({ runId: run.id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(other.client.runs.cancel({ runId: run.id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(other.client.listEvents({ runId: run.id, afterSeq: 0 })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(
    other.client.runners.revoke({ runnerId: s.registration.runnerId }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(other.client.projects.list({ workspaceId: s.workspace.id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(
    s.client.binding.link({ projectId: s.project.id, localPath: "/bad" }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(
    other.device.binding.link({ projectId: s.project.id, localPath: "/bad" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(rpc(app.url, s.headers).workspaces.list({})).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  const denied = await fetch(
    new URL(`/sse?topic=workspace:${other.workspace.id}&topic=run:${run.id}`, app.url),
    { headers: { cookie: other.cookie } },
  );
  expect(denied.status).toBe(404);
  expect((await fetch(new URL("/ws/runner", app.url))).status).toBe(401);
});

test("runner tokens link by repository within their workspace and preserve existing project metadata", async () => {
  const owner = await scenario(app.url);
  const other = await scenario(app.url);
  const second = await owner.client.runners.register({
    workspaceId: owner.workspace.id,
    name: "second machine",
  });
  const secondDevice = rpc(app.url, { authorization: `Bearer ${second.runnerToken}` });
  const input = { repoUrl: "git@example.org:team/new-repo.git", defaultBranch: "main" };
  const [firstLink, secondLink] = await Promise.all([
    owner.device.binding.link({ ...input, localPath: "/local/first" }),
    secondDevice.binding.link({ ...input, localPath: "/local/second" }),
  ]);
  expect(firstLink).toMatchObject({
    runnerId: owner.registration.runnerId,
    projectId: firstLink.project.id,
    localPath: "/local/first",
    project: { ...input, workspaceId: owner.workspace.id, name: "new-repo" },
  });
  expect(secondLink).toEqual({
    runnerId: second.runnerId,
    projectId: firstLink.project.id,
    localPath: "/local/second",
    project: firstLink.project,
  });
  const relink = await owner.device.binding.link({
    ...input,
    defaultBranch: "develop",
    name: "Replacement",
    localPath: "/local/updated",
  });
  expect(relink).toEqual({ ...firstLink, localPath: "/local/updated" });
  expect(await owner.client.binding.list({ projectId: firstLink.projectId })).toContainEqual({
    runnerId: owner.registration.runnerId,
    projectId: firstLink.projectId,
    localPath: "/local/updated",
  });
  const ownerProjects = await owner.client.projects.list({ workspaceId: owner.workspace.id });
  expect(ownerProjects.filter((project) => project.repoUrl === input.repoUrl)).toEqual([
    firstLink.project,
  ]);

  const existing = await owner.device.binding.link({
    repoUrl: owner.project.repoUrl!,
    defaultBranch: "develop",
    localPath: "/local/existing",
  });
  expect(existing.project).toEqual(owner.project);
  const separate = await other.device.binding.link({
    ...input,
    name: "An independent project",
    localPath: "/local/other",
  });
  expect(separate.projectId).not.toBe(firstLink.projectId);
  expect(separate.project).toMatchObject({
    ...input,
    workspaceId: other.workspace.id,
    name: "An independent project",
  });
  await expect(
    owner.client.binding.link({ ...input, localPath: "/local/denied" }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
});

test("requires the reviewed SHA and explicit truncation confirmation, and replays an offline merge intent", async () => {
  const s = await scenario(app.url);
  const run = await s.create();
  expect(run.status).toBe("queued");
  let runner = new FixtureRunner(app.url, s.headers);
  try {
    await runner.hello();
    const start = await runner.take("run.start", run.id);
    expect(start).toEqual({
      type: "run.start",
      run_id: run.id,
      project_id: s.project.id,
      prompt: "Add coverage",
      executor: "mock",
      base_ref: "main",
    });
    runner.send("accepted", { run_id: run.id });
    await s.waitStatus(run.id, "running");
    runner.send("finished", { run_id: run.id });
    await s.waitStatus(run.id, "running");
    runner.send("diff", { run_id: run.id, content: `${"x".repeat(maxArtifactBytes - 1)}🪶suffix` });
    runner.send("checks", { run_id: run.id });
    runner.send("finished", { run_id: run.id });
    await s.waitStatus(run.id, "awaiting_review");
    const diff = (await s.client.runs.listArtifacts({ runId: run.id })).find(
      ({ kind }) => kind === "diff",
    );
    expect(diff?.truncated).toBe(true);
    expect(Buffer.byteLength(diff?.content ?? "")).toBe(maxArtifactBytes - 1);
    await expect(
      s.client.runs.approve({ runId: run.id, headSha: oldSha, confirmTruncated: true }),
    ).rejects.toMatchObject({ code: "STALE_HEAD", data: { code: "stale_head" } });
    await expect(
      s.client.runs.approve({ runId: run.id, headSha: approvedSha }),
    ).rejects.toMatchObject({ code: "TRUNCATED_DIFF_UNCONFIRMED" });
    runner.close();
    await s.online(false);
    expect(
      (
        await s.client.runs.approve({
          runId: run.id,
          headSha: approvedSha,
          confirmTruncated: true,
        })
      ).status,
    ).toBe("merging");
    runner = new FixtureRunner(app.url, s.headers);
    await runner.hello([{ run_id: run.id, last_acked_seq: 0 }]);
    expect(await runner.take("run.merge", run.id)).toMatchObject({
      run_id: run.id,
      head_sha: approvedSha,
    });
    runner.send("conflict", { run_id: run.id });
    expect((await s.waitStatus(run.id, "awaiting_review")).errorCode).toBe("checkout_dirty");
    await s.client.runs.approve({ runId: run.id, headSha: approvedSha, confirmTruncated: true });
    await runner.take("run.merge", run.id);
    runner.send("merged", { run_id: run.id });
    expect((await s.waitStatus(run.id, "merged")).mergedSha).toBe(
      fixtures.merged.message.merged_sha,
    );
  } finally {
    runner.close();
  }
}, 15_000);

test("reject creates one child transactionally, rolling back if child insertion fails", async () => {
  const s = await scenario(app.url);
  const run = await s.create();
  const runner = new FixtureRunner(app.url, s.headers);
  try {
    await runner.hello();
    await runner.take("run.start", run.id);
    runner.send("accepted", { run_id: run.id });
    runner.send("diff", { run_id: run.id });
    runner.send("checks", { run_id: run.id });
    runner.send("finished", { run_id: run.id });
    await s.waitStatus(run.id, "awaiting_review");
    await app.db.execute(
      sql`alter table runs add constraint test_reject_child check (feedback is distinct from 'force rollback')`,
    );
    try {
      await expect(
        s.client.runs.reject({ runId: run.id, feedback: "force rollback" }),
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expect((await s.read(run.id)).status).toBe("awaiting_review");
    } finally {
      await app.db.execute(sql`alter table runs drop constraint test_reject_child`);
    }
    const results = await Promise.allSettled([
      s.client.runs.reject({ runId: run.id, feedback: "add tests" }),
      s.client.runs.reject({ runId: run.id, feedback: "add tests" }),
    ]);
    const successes = results.filter((result) => result.status === "fulfilled");
    expect(successes).toHaveLength(1);
    const child = successes[0]!.value;
    expect(child).toMatchObject({ parentRunId: run.id, feedback: "add tests", status: "queued" });
    expect((await s.read(run.id)).status).toBe("rejected");
    expect(await runner.take("run.start", child.id)).toMatchObject({
      run_id: child.id,
      feedback: "add tests",
      parent_head_sha: approvedSha,
    });
  } finally {
    runner.close();
  }
}, 15_000);

test("acknowledges only consecutive events, ignores duplicate writes, and resumes acknowledged progress", async () => {
  const s = await scenario(app.url);
  const run = await s.create();
  let runner = new FixtureRunner(app.url, s.headers);
  try {
    await runner.hello();
    await runner.take("run.start", run.id);
    runner.send("accepted", { run_id: run.id });
    runner.send("events", { run_id: run.id, events: [fixtures.events.message.events[1]] });
    expect((await runner.take("ack", run.id)).seq).toBe(0);
    // A cursor must never pass an event that could still be delivered.
    expect(await s.client.listEvents({ runId: run.id, afterSeq: 0 })).toEqual([]);
    runner.send("events", { run_id: run.id });
    expect((await runner.take("ack", run.id)).seq).toBe(2);
    runner.send("events", {
      run_id: run.id,
      events: [{ seq: 1, kind: "ignored", payload: { text: "different" } }],
    });
    expect((await runner.take("ack", run.id)).seq).toBe(2);
    expect(await s.client.listEvents({ runId: run.id, afterSeq: 0 })).toEqual(
      fixtures.events.message.events.map((event) => runEvent.parse(event)),
    );
    const replay = [
      { seq: 3, kind: "output", payload: "true" },
      { seq: 4, kind: "output", payload: null },
    ];
    runner.send("events", { run_id: run.id, events: replay });
    expect((await runner.take("ack", run.id)).seq).toBe(4);
    expect(await s.client.listEvents({ runId: run.id, afterSeq: 2 })).toEqual(replay);
    runner.close();
    await s.online(false);
    await s.client.runs.cancel({ runId: run.id });
    runner = new FixtureRunner(app.url, s.headers);
    const welcome = await runner.hello([{ run_id: run.id, last_acked_seq: 1 }]);
    expect(welcome.resume).toEqual([{ run_id: run.id, last_acked_seq: 4 }]);
    await runner.take("run.cancel", run.id);
    runner.send("cancelled", { run_id: run.id });
    await s.waitStatus(run.id, "cancelled");
    runner.close();
    await s.online(false);
    runner = new FixtureRunner(app.url, s.headers);
    expect((await runner.hello([{ run_id: run.id, last_acked_seq: 2 }])).cleanup_run_ids).toEqual([
      run.id,
    ]);
  } finally {
    runner.close();
  }
}, 15_000);

test("only dispatches within concurrency and immediately returns an unaccepted run to the queue on disconnect", async () => {
  const s = await scenario(app.url);
  const first = await s.create();
  const second = await s.create();
  let runner = new FixtureRunner(app.url, s.headers);
  try {
    await runner.hello();
    await runner.take("run.start", first.id);
    expect((await s.read(second.id)).status).toBe("queued");
    runner.close();
    const queued = await s.waitStatus(first.id, "queued");
    expect(queued.runnerId).toBeNull();
    runner = new FixtureRunner(app.url, s.headers);
    await runner.hello();
    await runner.take("run.start", first.id);
    runner.send("accepted", { run_id: first.id });
    runner.send("failed", { run_id: first.id });
    await s.waitStatus(first.id, "failed");
    await runner.take("run.start", second.id);
  } finally {
    runner.close();
  }
}, 15_000);

test("grace scan fails running, cancels cancelling, and returns merging to review after runner loss", async () => {
  const short = await harness({ lostGraceMs: 300 });
  try {
    const s = await scenario(short.url);
    const running = await s.create();
    const cancelling = await s.create();
    const merging = await s.create();
    const runner = new FixtureRunner(short.url, s.headers);
    await runner.ready;
    runner.send("hello", {
      active_runs: [],
      capabilities: { executors: ["mock"], max_concurrency: 3 },
    });
    await runner.take("welcome");
    for (const run of [running, cancelling, merging]) {
      await runner.take("run.start", run.id);
      runner.send("accepted", { run_id: run.id });
      await s.waitStatus(run.id, "running");
    }
    runner.send("diff", { run_id: merging.id });
    runner.send("checks", { run_id: merging.id });
    runner.send("finished", { run_id: merging.id });
    await s.waitStatus(merging.id, "awaiting_review");
    await s.client.runs.cancel({ runId: cancelling.id });
    await s.client.runs.approve({ runId: merging.id, headSha: approvedSha });
    runner.close();
    expect((await s.waitStatus(running.id, "failed")).errorCode).toBe("runner_lost");
    expect((await s.waitStatus(cancelling.id, "cancelled")).errorCode).toBeNull();
    expect((await s.waitStatus(merging.id, "awaiting_review")).errorCode).toBe("runner_lost");
  } finally {
    await short.close();
  }
}, 15_000);

test("emits authorized SSE invalidations and accepts the signed session bearer", async () => {
  const s = await scenario(app.url);
  expect(s.signedToken).toBeTruthy();
  const headers = { authorization: `Bearer ${s.signedToken}` };
  expect((await rpc(app.url, headers).workspaces.list({}))[0]).toEqual(s.workspace);
  const response = await fetch(new URL(`/sse?topic=workspace:${s.workspace.id}`, app.url), {
    headers,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  try {
    expect(decoder.decode((await reader.read()).value)).toBe(": connected\n\n");
    await s.create();
    expect(decoder.decode((await reader.read()).value)).toBe(
      `event: invalidate\ndata: workspace:${s.workspace.id}\n\n`,
    );
  } finally {
    await reader.cancel();
  }
});

test("Device Flow needs browser approval and redeems once into a hashed and revocable runner token", async () => {
  const { cookie, client, workspace } = await login(app.url);
  const codeResult = await post(app.url, "/api/auth/device/code", {
    client_id: "kipivo-cli",
    runner_name: "Pi",
  });
  expect(codeResult.status).toBe(200);
  const code = (await codeResult.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
  };
  expect(new URL(code.verification_uri).pathname).toBe("/device");
  const payload = {
    client_id: "kipivo-cli",
    device_code: code.device_code,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  };
  expect((await post(app.url, "/api/auth/device/token", payload)).status).toBe(400);
  const page = await fetch(new URL("/device", app.url), { headers: { cookie } });
  expect(page.status).toBe(200);
  const form = await page.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(form)?.[1];
  const formCookie = page.headers.getSetCookie()[0]?.split(";")[0];
  expect(csrf).toBeTruthy();
  const approve = await fetch(new URL("/device", app.url), {
    method: "POST",
    headers: { cookie: `${cookie}; ${formCookie}`, origin: testOrigin },
    body: new URLSearchParams({ csrf: csrf!, action: "approve", user_code: code.user_code }),
  });
  expect(approve.status).toBe(200);
  const redeemed = await post(app.url, "/api/auth/device/runner-token", payload);
  if (!redeemed.ok) throw new Error(`Redeem ${redeemed.status}: ${await redeemed.text()}`);
  const token = (await redeemed.json()) as { runner_id: string; runner_token: string };
  const [dbToken] = await app.db
    .select()
    .from(runnerTokens)
    .where(eq(runnerTokens.runnerId, token.runner_id));
  expect(dbToken?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  expect(dbToken?.tokenPrefix).toBe(token.runner_token.slice(0, 12));
  expect((await post(app.url, "/api/auth/device/runner-token", payload)).status).toBe(400);
  expect((await client.runners.list({ workspaceId: workspace.id }))[0]).toMatchObject({
    id: token.runner_id,
    name: "Pi",
  });
  await client.runners.revoke({ runnerId: token.runner_id });
  expect(
    (
      await fetch(new URL("/ws/runner", app.url), {
        headers: { authorization: `Bearer ${token.runner_token}` },
      })
    ).status,
  ).toBe(401);
});

test("rejects incompatible runner versions and unauthenticated dev login when the flag is disabled", async () => {
  const disabled = await harness({ devLogin: false });
  try {
    expect((await post(disabled.url, "/api/auth/dev-login", { username: "test" })).status).toBe(
      404,
    );
  } finally {
    await disabled.close();
  }
  const s = await scenario(app.url);
  const runner = new FixtureRunner(app.url, s.headers);
  try {
    await runner.ready;
    runner.send("hello", { protocol_version: 2 });
    expect(await runner.take("welcome")).toMatchObject(fixtures.incompatible.message);
  } finally {
    runner.close();
  }
});

test("UTF-8 truncation never returns a partial multibyte character", () => {
  const result = truncateArtifact(`${"x".repeat(maxArtifactBytes - 2)}文suffix`);
  expect(result.truncated).toBe(true);
  expect(result.content).toHaveLength(maxArtifactBytes - 2);
});

test("starts GitHub OAuth with the registered callback and sets the state cookie", async () => {
  const oauth = await harness({
    github: { clientId: "test-client-id", clientSecret: "test-client-secret" },
  });
  try {
    const page = await fetch(new URL("/device", oauth.url));
    const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())?.[1];
    const cookie = page.headers.getSetCookie()[0]?.split(";")[0];
    expect(csrf).toBeTruthy();
    const response = await fetch(new URL("/device", oauth.url), {
      method: "POST",
      redirect: "manual",
      headers: { origin: testOrigin, cookie: cookie! },
      body: new URLSearchParams({ csrf: csrf!, action: "sign-in" }),
    });
    expect(response.status).toBe(303);
    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
    const redirect = new URL(response.headers.get("location")!);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(
      "https://github.com/login/oauth/authorize",
    );
    expect(redirect.searchParams.get("redirect_uri")).toBe(
      `${testOrigin}/api/auth/callback/github`,
    );
    expect(redirect.searchParams.get("state")).toBeTruthy();
  } finally {
    await oauth.close();
  }
});
