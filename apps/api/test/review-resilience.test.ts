import { afterAll, beforeAll, expect, test } from "bun:test";
import { runs } from "@kipivo/db/schema";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { eq } from "drizzle-orm";
import { transitionRun } from "../src/runs";
import { FixtureRunner, harness, rpc, scenario } from "./harness";

let app: Awaited<ReturnType<typeof harness>>;
let peer: Awaited<ReturnType<Awaited<ReturnType<typeof harness>>["startPeer"]>>;
beforeAll(async () => {
  app = await harness({ lostGraceMs: 30_000 });
  peer = await app.startPeer();
}, 15_000);
afterAll(() => app?.close());

const headSha = fixtures.finished.message.head_sha;
const invalidTransition = {
  code: "INVALID_RUN_TRANSITION",
  data: { code: "invalid_run_transition" },
};

async function finish(runner: FixtureRunner, runId: string) {
  await runner.take("run.start", runId);
  runner.send("accepted", { run_id: runId });
  runner.send("diff", { run_id: runId });
  runner.send("checks", { run_id: runId });
  runner.send("finished", { run_id: runId });
}

const comment = {
  filePath: "fixture.ts",
  side: "new" as const,
  lineStart: 2,
  lineEnd: 4,
  body: "Cover the retry.",
};

test("concurrent status-fenced updates can consume an expected status only once", async () => {
  const s = await scenario(app.url);
  const run = await s.create();
  const updates = await Promise.all(
    Array.from({ length: 6 }, () =>
      app.db.transaction((tx) => transitionRun(tx, run.id, "queued", "cancelled")),
    ),
  );
  expect(updates.filter(Boolean)).toEqual([expect.objectContaining({ status: "cancelled" })]);
  expect(await s.read(run.id)).toMatchObject({ status: "cancelled" });
});

test.each(["approve", "reject"] as const)(
  "duplicate runs.%s across API instances applies the review once",
  async (decision) => {
    const s = await scenario(app.url);
    const second = rpc(peer.url, { cookie: s.cookie });
    const runner = new FixtureRunner(app.url, s.headers);
    try {
      await runner.hello();
      const run = await s.create();
      await finish(runner, run.id);
      await s.waitStatus(run.id, "awaiting_review");
      const decide = (client: typeof s.client) =>
        decision === "approve"
          ? client.runs.approve({ runId: run.id, headSha })
          : client.runs.reject({ runId: run.id, inlineComments: [comment] });
      const results = await Promise.allSettled([decide(s.client), decide(second), decide(second)]);
      const [winner] = results.filter((item) => item.status === "fulfilled");
      if (!winner) throw new Error("All review requests failed");
      expect(winner.value.status).toBe(decision === "approve" ? "merging" : "queued");
      expect(results.filter((item) => item.status === "rejected")).toEqual(
        Array.from({ length: 2 }, () =>
          expect.objectContaining({ reason: expect.objectContaining(invalidTransition) }),
        ),
      );
      await expect(decide(s.client)).rejects.toMatchObject(invalidTransition);
      const children = await app.db.select().from(runs).where(eq(runs.parentRunId, run.id));
      if (decision === "reject") {
        expect(children.map(({ id }) => id)).toEqual([winner.value.id]);
        expect(await s.client.runs.listReviewComments({ runId: run.id })).toEqual([
          expect.objectContaining(comment),
        ]);
        expect(await s.read(run.id)).toMatchObject({ status: "rejected" });
      } else {
        expect(children).toEqual([]);
        expect(await runner.take("run.merge", run.id)).toMatchObject({ head_sha: headSha });
        runner.send("merged", { run_id: run.id });
        runner.send("merged", { run_id: run.id });
        const merged = await s.waitStatus(run.id, "merged");
        expect(merged.mergedSha).toBe(fixtures.merged.message.merged_sha);
        runner.send("merged", { run_id: run.id, merged_sha: "e".repeat(40) });
        // A following event ACK proves the duplicate merge result has been processed.
        runner.send("events", { run_id: run.id });
        await runner.take("ack", run.id);
        expect(await s.read(run.id)).toEqual(merged);
      }
    } finally {
      runner.close();
    }
  },
  15_000,
);

test.each(["approve", "reject"] as const)(
  "concurrent duplicate approval %s returns the original decision and applies it once",
  async (decision) => {
    const s = await scenario(app.url);
    const second = rpc(peer.url, { cookie: s.cookie });
    const runner = new FixtureRunner(app.url, s.headers);
    try {
      await runner.hello();
      const bot = await s.client.bots.create({
        workspaceId: s.workspace.id,
        name: "Fixture",
        rolePrompt: "Apply fixture changes.",
        defaultProjectId: s.project.id,
        defaultExecutor: "mock",
        approvalMode: "ask",
      });
      const queued = await s.client.messages.send({
        botId: bot.id,
        content: "Update the fixture.",
      });
      const runId = queued.runId!;
      expect(runId).toBeString();
      await finish(runner, runId);
      await s.waitStatus(runId, "awaiting_review");
      const [approval] = await s.client.approvals.list({ botId: bot.id });
      expect(approval).toMatchObject({ runId, kind: "merge_diff", status: "pending" });
      const approvalId = approval!.id;
      const input = {
        approvalId,
        decision,
        ...(decision === "reject" && { inlineComments: [comment] }),
      };
      const [decided, ...duplicates] = await Promise.all([
        s.client.approvals.decide(input),
        second.approvals.decide(input),
        s.client.approvals.decide(input),
      ]);
      expect(decided).toMatchObject({
        id: approvalId,
        status: decision === "approve" ? "approved" : "rejected",
      });
      expect(duplicates).toEqual([decided, decided]);
      const opposite = decision === "approve" ? "reject" : "approve";
      expect(await second.approvals.decide({ approvalId, decision: opposite })).toEqual(decided);
      const children = await app.db.select().from(runs).where(eq(runs.parentRunId, runId));
      if (decision === "approve") {
        expect(children).toEqual([]);
        expect(await s.read(runId)).toMatchObject({ status: "merging" });
        expect(await runner.take("run.merge", runId)).toMatchObject({ head_sha: headSha });
      } else {
        expect(children).toHaveLength(1);
        expect(await s.read(runId)).toMatchObject({ status: "rejected" });
        expect(await s.client.runs.listReviewComments({ runId })).toEqual([
          expect.objectContaining(comment),
        ]);
      }
    } finally {
      runner.close();
    }
  },
  15_000,
);
