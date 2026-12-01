import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { BotRuntime, BotTurnInput } from "../src/agent";
import { memorySuggestions, runReviewComments } from "@kipivo/db/schema";
import { FixtureRunner, harness, login, scenario, waitFor } from "./harness";

type Actor = Awaited<ReturnType<typeof scenario>>;

async function awaitReview(actor: Actor, runner: FixtureRunner, runId: string) {
  await runner.take("run.start", runId);
  runner.send("accepted", { run_id: runId });
  await actor.waitStatus(runId, "running");
  runner.send("diff", { run_id: runId });
  runner.send("checks", { run_id: runId });
  runner.send("finished", { run_id: runId });
  await actor.waitStatus(runId, "awaiting_review");
}

test("feedback creates a private draft and requires explicit consent to persist Memory", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const other = await login(app.url);
    const runner = new FixtureRunner(app.url, actor.headers);
    await runner.hello();
    const run = await actor.create();
    await awaitReview(actor, runner, run.id);
    const comment = {
      filePath: "src/example.ts",
      lineStart: 12,
      lineEnd: 13,
      side: "new",
      body: "Document each retry limit.",
    } as const;
    await actor.client.runs.reject({ runId: run.id, inlineComments: [comment] });
    const scope = { workspaceId: actor.workspace.id };
    const [draft] = await actor.client.memories.listSuggestions(scope);
    expect(draft).toMatchObject({
      ...scope,
      projectId: actor.project.id,
      botId: null,
      sourceRunId: run.id,
      status: "pending",
      targetKind: "memory",
      suggestedContent: "src/example.ts:12-13 (new)\nDocument each retry limit.",
    });
    expect(await actor.client.memories.list(scope)).toEqual([]);
    expect(await actor.client.skills.list(scope)).toEqual([]);
    await expect(other.client.memories.listSuggestions(scope)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const resolution = {
      suggestionId: draft!.id,
      decision: "accept",
      editedContent: "Document why each retry limit was chosen.",
    } as const;
    await expect(other.client.memories.resolveSuggestion(resolution)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const accepted = await Promise.all([
      actor.client.memories.resolveSuggestion(resolution),
      actor.client.memories.resolveSuggestion(resolution),
    ]);
    expect(accepted).toEqual([
      expect.objectContaining({ status: "accepted" }),
      expect.objectContaining({ status: "accepted" }),
    ]);
    expect(await actor.client.memories.listSuggestions(scope)).toEqual([]);
    expect(await actor.client.memories.list(scope)).toEqual([
      expect.objectContaining({
        scope: "workspace",
        botId: null,
        content: resolution.editedContent,
      }),
    ]);
    await actor.client.account.delete({ confirm: "DELETE" });
    expect(
      await app.db
        .select()
        .from(memorySuggestions)
        .where(eq(memorySuggestions.sourceRunId, run.id)),
    ).toEqual([]);
    expect(
      await app.db.select().from(runReviewComments).where(eq(runReviewComments.runId, run.id)),
    ).toEqual([]);
  } finally {
    await app.close();
  }
});

test("model-refined Bot feedback remains pending and can produce a workspace-only Skill", async () => {
  const calls: BotTurnInput[] = [];
  const botRuntime: BotRuntime = {
    start(input) {
      calls.push(input);
      return {
        steer: () => false,
        result: Promise.resolve({
          text: JSON.stringify({
            suggestions: [
              { targetKind: "skill", suggestedContent: "## API review\nCheck the retry policy." },
              { targetKind: "memory", suggestedContent: "Use bounded retries." },
            ],
          }),
        }),
      };
    },
  };
  const app = await harness({ botRuntime });
  try {
    const actor = await scenario(app.url);
    const scope = { workspaceId: actor.workspace.id };
    const bot = await actor.client.bots.create({
      ...scope,
      name: "Review fixture",
      rolePrompt: "Do the task.",
      defaultProjectId: actor.project.id,
      defaultExecutor: "mock",
      approvalMode: "ask",
    });
    const runner = new FixtureRunner(app.url, actor.headers);
    await runner.hello();
    const sent = await actor.client.messages.send({ botId: bot.id, content: "Write a change." });
    await awaitReview(actor, runner, sent.runId!);
    const [approval] = await actor.client.approvals.list({ botId: bot.id });
    await actor.client.approvals.decide({
      approvalId: approval!.id,
      decision: "reject",
      feedback: "Review the retry policy.",
    });
    const drafts = await waitFor(
      () => actor.client.memories.listSuggestions(scope),
      (rows) => rows.length === 2,
      "refined suggestions",
    );
    expect(calls).toEqual([expect.objectContaining({ readOnly: true, history: [] })]);
    expect(calls[0]?.prompt).toContain("Review the retry policy.");
    expect(
      drafts.every((draft) => draft.sourceRunId === sent.runId && draft.botId === bot.id),
    ).toBe(true);
    expect(await actor.client.skills.list(scope)).toEqual([]);
    const skill = drafts.find((draft) => draft.targetKind === "skill")!;
    const memory = drafts.find((draft) => draft.targetKind === "memory")!;
    const editedContent = "## Review retries\nVerify that timeout tests cover every retry.";
    await actor.client.memories.resolveSuggestion({
      suggestionId: skill.id,
      decision: "accept",
      editedContent,
    });
    await actor.client.memories.resolveSuggestion({ suggestionId: memory.id, decision: "dismiss" });
    expect(await actor.client.skills.list(scope)).toEqual([
      expect.objectContaining({
        availability: "selected",
        workspaceIds: [],
        instructions: editedContent,
      }),
    ]);
    expect(await actor.client.memories.list(scope)).toEqual([]);
    expect(await actor.client.memories.listSuggestions(scope)).toEqual([]);
  } finally {
    await app.close();
  }
});
