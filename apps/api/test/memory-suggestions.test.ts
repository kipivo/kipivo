import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { BotRuntime, BotTurnInput } from "@kipivo/agent-runtime";
import { memories, memorySuggestions, runReviewComments, runs } from "@kipivo/db/schema";
import { draftMemorySuggestion, refineMemorySuggestions } from "../src/bots/memory-suggestions";
import type { ReadOnlyAnalysis } from "../src/agent/read-only";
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
              {
                targetKind: "skill",
                suggestedContent: "## API review\nCheck the retry policy.",
                relevance: 39,
                futureValue: 38,
              },
              {
                targetKind: "memory",
                suggestedContent: "Use bounded retries.",
                relevance: 28,
                futureValue: 28,
              },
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

const draftFeedback = "Original heuristic feedback";
type App = Awaited<ReturnType<typeof harness>>;

async function seedDraft(app: App, actor: Actor, botId?: string) {
  const runId = await app.db.transaction(async (tx) => {
    const [run] = await tx
      .insert(runs)
      .values({ taskId: actor.task.id, botId, executor: "mock" })
      .returning();
    await draftMemorySuggestion(tx, run!.id, draftFeedback);
    return run!.id;
  });
  return {
    refine: (analyze: ReadOnlyAnalysis) =>
      refineMemorySuggestions(app.db, app.botServices.realtime, analyze, runId),
    read: () =>
      app.db.select().from(memorySuggestions).where(eq(memorySuggestions.sourceRunId, runId)),
  };
}

const scored = (suggestedContent: string, relevance = 28, futureValue = 28) => ({
  targetKind: "memory",
  suggestedContent,
  relevance,
  futureValue,
  rationale: "  A reusable practice.  ",
});

test("the 70-point boundary admits reusable feedback and dismisses valid empty or low-score results", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const cases = [
      {
        suggestions: [scored("Rerun the tests", 28, 27)],
        status: "dismissed",
        content: draftFeedback,
      },
      { suggestions: [], status: "dismissed", content: draftFeedback },
      {
        suggestions: [scored("One-time typo", 12, 10), scored("Keep bounded retries")],
        status: "pending",
        content: "Keep bounded retries",
      },
    ];
    for (const { suggestions, status, content } of cases) {
      const draft = await seedDraft(app, actor);
      await draft.refine(async (input) => {
        expect(input.timeoutMs).toBe(15_000);
        expect(input.systemPrompt).toContain("futureValue");
        return JSON.stringify({ suggestions });
      });
      expect(await draft.read()).toMatchObject([{ status, suggestedContent: content }]);
    }
    expect(await actor.client.memories.list({ workspaceId: actor.workspace.id })).toEqual([]);
    expect(await actor.client.skills.list({ workspaceId: actor.workspace.id })).toEqual([]);
  } finally {
    await app.close();
  }
});

test("normalized duplicates are removed against visible workspace and Bot memories only", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const outsider = await login(app.url);
    const workspaceId = actor.workspace.id;
    const createBot = (name: string) =>
      actor.client.bots.create({
        workspaceId,
        name,
        rolePrompt: "Help with review.",
        defaultExecutor: "mock",
      });
    const bot = await createBot("Review Bot");
    const sibling = await createBot("Sibling Bot");
    await app.db.insert(memories).values([
      { workspaceId, scope: "workspace", content: "  CAFÉ\n\tRetries  " },
      { workspaceId, botId: bot.id, scope: "bot", content: "Private policy" },
      { workspaceId, botId: sibling.id, scope: "bot", content: "Sibling policy" },
      { workspaceId: outsider.workspace.id, scope: "workspace", content: "Other workspace policy" },
    ]);
    const duplicate = await seedDraft(app, actor, bot.id);
    await duplicate.refine(async () =>
      JSON.stringify({ suggestions: [scored("Cafe\u0301 retries"), scored("private  POLICY")] }),
    );
    expect(await duplicate.read()).toMatchObject([
      { status: "dismissed", suggestedContent: draftFeedback },
    ]);

    const distinct = await seedDraft(app, actor, bot.id);
    await distinct.refine(async () =>
      JSON.stringify({ suggestions: [scored("Sibling policy"), scored("Other workspace policy")] }),
    );
    expect((await distinct.read()).map((row) => row.suggestedContent).sort()).toEqual([
      "Other workspace policy",
      "Sibling policy",
    ]);

    const standalone = await seedDraft(app, actor);
    await standalone.refine(async () =>
      JSON.stringify({ suggestions: [scored("Private policy"), scored("private  POLICY")] }),
    );
    expect(await standalone.read()).toMatchObject([
      { status: "pending", suggestedContent: "Private policy" },
    ]);
  } finally {
    await app.close();
  }
});

test("unavailable, timed-out or invalid analysis preserves the draft and cannot overwrite a human decision", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const draft = await seedDraft(app, actor);
    const [original] = await draft.read();
    const analyzers: ReadOnlyAnalysis[] = [
      async () => undefined,
      async () => {
        throw new DOMException("Fixture timeout", "TimeoutError");
      },
      async () => '{"suggestions": [',
      async () =>
        JSON.stringify({ suggestions: [{ targetKind: "memory", suggestedContent: "No scores" }] }),
      async () => JSON.stringify({ suggestions: [scored("Invalid score", 41, 40)] }),
      async () => JSON.stringify({ suggestions: [scored("Fractional score", 38.5, 40)] }),
      async () =>
        JSON.stringify({
          suggestions: [{ ...scored("Long rationale"), rationale: "r".repeat(301) }],
        }),
    ];
    for (const analyze of analyzers) {
      await draft.refine(analyze);
      expect(await draft.read()).toEqual([original!]);
    }
    await draft.refine(async () => {
      await actor.client.memories.resolveSuggestion({
        suggestionId: original!.id,
        decision: "dismiss",
      });
      return JSON.stringify({ suggestions: [scored("Later analyzer response")] });
    });
    expect(await draft.read()).toMatchObject([
      { status: "dismissed", suggestedContent: draftFeedback },
    ]);
  } finally {
    await app.close();
  }
});
